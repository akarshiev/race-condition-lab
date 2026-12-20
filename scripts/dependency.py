"""Fetch the pinned JDBC driver from Maven Central and verify its SHA-256."""
import hashlib
from pathlib import Path
import urllib.request

version = '42.7.15'
base = f'https://repo.maven.apache.org/maven2/org/postgresql/postgresql/{version}/postgresql-{version}.jar'
target = Path('lib/postgresql.jar')
target.parent.mkdir(exist_ok=True)
expected = '9776fca62dfc84f312d5c1aff9791f6f3cf56d518a8eca4a3a8dca7a95ef8881'
if not target.exists() or hashlib.sha256(target.read_bytes()).hexdigest() != expected:
    content = urllib.request.urlopen(base, timeout=120).read()
    if hashlib.sha256(content).hexdigest() != expected:
        raise RuntimeError('JDBC checksum mismatch')
    target.write_bytes(content)
print(f'PostgreSQL JDBC {version}: checksum verified')
