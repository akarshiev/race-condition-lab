"""HTTP contract and actual streamed event checks; run with the Java server started."""
import json
import os
import time
import unittest
import urllib.error
import urllib.request

BASE = os.environ.get('BASE_URL', 'http://localhost:8088')
for attempt in range(100):
    try:
        with urllib.request.urlopen(BASE + '/api/health', timeout=2) as response:
            if response.status == 200:
                break
    except (OSError, urllib.error.URLError):
        time.sleep(0.2)
else:
    raise SystemExit('Server did not become healthy')

class HttpTests(unittest.TestCase):
    def request(self, path, method='GET'):
        return urllib.request.urlopen(urllib.request.Request(BASE + path, method=method), timeout=30)

    def test_health_and_static_assets(self):
        for path, content_type in [('/', 'text/html'), ('/style.css', 'text/css'), ('/app.js', 'text/javascript'), ('/favicon.svg', 'image/svg+xml')]:
            with self.request(path) as response:
                self.assertEqual(response.status, 200)
                self.assertIn(content_type, response.headers['Content-Type'])
        with self.request('/api/health') as response:
            self.assertEqual(json.load(response)['database'], 'connected')

    def test_all_strategies_stream_database_results(self):
        for strategy in ['unsafe', 'atomic', 'optimistic', 'pessimistic']:
            with self.subTest(strategy=strategy), self.request('/api/run?strategy=' + strategy + '&buyers=5&delay=80', 'POST') as response:
                self.assertIn('text/event-stream', response.headers['Content-Type'])
                events = []
                result = None
                kind = None
                ended = False
                for raw in response:
                    line = raw.decode().strip()
                    if line.startswith('event: '):
                        kind = line[7:]
                    if not line.startswith('data: '):
                        continue
                    data = json.loads(line[6:])
                    if kind == 'transaction':
                        self.assertIsNone(result, 'Transaction event came after result')
                        events.append(data)
                    elif kind == 'result':
                        result = data
                    elif kind == 'failure':
                        self.fail(data['error'])
                    elif kind == 'end':
                        ended = True
                self.assertTrue(ended)
                self.assertEqual(result['sold'], 5 if strategy == 'unsafe' else 1)
                self.assertEqual(result['remaining'], 0)
                self.assertEqual(result['errors'], 0)
                self.assertEqual(sum(e['phase'] == 'committed' for e in events), result['sold'])
                self.assertEqual([e['sequence'] for e in events], list(range(1, len(events) + 1)))

    def test_invalid_settings_and_methods(self):
        for path, method, status in [('/api/run', 'GET', 405), ('/api/run?buyers=99', 'POST', 400), ('/api/run?delay=-1', 'POST', 400), ('/api/run?strategy=unknown', 'POST', 400), ('/missing', 'GET', 404)]:
            with self.subTest(path=path), self.assertRaises(urllib.error.HTTPError) as raised:
                self.request(path, method)
            self.assertEqual(raised.exception.code, status)
            raised.exception.close()

    def test_cross_site_run_is_rejected(self):
        request = urllib.request.Request(BASE + '/api/run', method='POST', headers={'Sec-Fetch-Site': 'cross-site'})
        with self.assertRaises(urllib.error.HTTPError) as raised:
            urllib.request.urlopen(request)
        self.assertEqual(raised.exception.code, 403)
        raised.exception.close()

if __name__ == '__main__':
    unittest.main(verbosity=2)
