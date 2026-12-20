# Race Condition Lab

**One ticket. Concurrent buyers. Watch real transactions race.**

An interactive concurrency playground with a Java 21+ backend, PostgreSQL, and a dependency-free browser interface. Run the same booking scenario with no protection, atomic SQL, optimistic locking, or pessimistic locking. Follow individual transaction events live and inspect the SQL behind each approach.

## Quick start

Requirements: Docker Compose, JDK 21+, Python 3 (first-time JDBC download only).

```sh
docker compose up -d --wait
sh scripts/start.sh
```

Open **http://localhost:8088**. Choose an approach, adjust the buyer count, and run the experiment. The default database uses local-only port `55432`; no other database is modified.

```sh
sh scripts/test.sh  # requires PostgreSQL; integration tests use real concurrent transactions
```

There is no Node.js build step. The only backend dependency is PostgreSQL JDBC 42.7.15, downloaded from Maven Central and checked against a pinned SHA-256 by `scripts/dependency.py`. Java sources compile with `--release 21`.

## The experiment

Each run creates a unique inventory row with one ticket. Each buyer gets its own JDBC connection and `READ COMMITTED` transaction. An order counts only after its transaction commits. Final metrics are queried from PostgreSQL, not derived from the animation.

| Approach | Coordination | Expected result |
|---|---|---|
| No protection | All buyers read `remaining=1` before writes | Every buyer books; a lost update leaves inventory at 0 despite multiple orders |
| Atomic SQL | `UPDATE … SET remaining=remaining-1 WHERE remaining>0`; check affected rows | One booking, remaining buyers roll back |
| Optimistic locking | All buyers read one version; `UPDATE … WHERE version=:seen` | One booking, others detect version conflicts and roll back |
| Pessimistic locking | `SELECT … FOR UPDATE` before checking stock | One booking, waiting buyers subsequently read 0 and roll back |

The naive and optimistic examples use a **read barrier** so the interleaving is repeatable. All modes coordinate the start. A deliberate processing delay makes the race easier to observe. This is a teaching experiment, **not a database performance benchmark**. Latency is server wall time including connections, synchronization, and the injected delay.

The shared ticket identifier deliberately has no uniqueness constraint in the orders table: adding that constraint would mask the stale-read bug being demonstrated. Each buyer can create at most one order within a run. Optimistic conflicts are rejected without retries in v0.1.

Timeline `waiting` means a row lock is being requested; it does not prove that the database actually blocked the connection. `locked` is emitted only after the locking query returns. SQL panels show simplified transaction outlines; the implementation is in `src/main/java/lab/Lab.java`.

## Interface

- 2–12 simultaneous buyers and 0–1200 ms injected processing delay.
- Per-buyer status and a live transaction timeline streamed over HTTP (SSE framing in a POST fetch response).
- Final counts, run identifier, and a JSON export of actual events/results.
- Share a setup through URL parameters in the fragment; this shares configuration, not a saved result.
- Light/dark theme, keyboard-accessible controls, responsive layout, reduced-motion support.

## Architecture

```text
Browser → POST /api/run → virtual-thread coordinator
                  ↓             ↓
            event stream   independent JDBC transactions
                  ↓             ↓
           live timeline   PostgreSQL inventory + orders
```

The lightweight HTTP server is the JDK's `HttpServer`. Static assets and the API share one origin. Java virtual threads isolate buyers without a separate worker framework. An SSE queue serializes observed events with monotonically increasing sequence numbers and timestamps; final results follow all buyer events.

## API

- `GET /api/health` — database connectivity (200 or 503).
- `POST /api/run?strategy=atomic&buyers=5&delay=600` — stream `transaction`, `result`, and `end` frames; failures use `failure`.
- Strategies: `unsafe`, `atomic`, `optimistic`, `pessimistic`.
- Invalid settings return 400; unsupported methods return 405; more than two concurrent runs return 429.

Run state is isolated by UUID. The server limits concurrency to two experiments, uses SQL/lock timeouts, and completes in-flight commits even if a client disconnects. Experiment rows older than a day are removed on startup. There are no accounts or personal data.

## Configuration and deployment

| Variable | Default |
|---|---|
| `PORT` | `8088` |
| `JDBC_URL` | `jdbc:postgresql://localhost:55432/racelab?connectTimeout=3&socketTimeout=15` |
| `DB_USER` | `lab` |
| `DB_PASSWORD` | `lab-local-only` |

### Deploy on Render

The repository includes `Dockerfile` and `render.yaml`. In Render, create a Blueprint from this repository. The Blueprint defines a free Docker web service, a free PostgreSQL database, database environment references, and `/api/health` as the health check. Review the hosting plan and current free-tier limitations before applying it; free databases may expire and free services may sleep. Do not select a paid plan unless you intend to pay for it.

A Docker image can also be built and run on any compatible host:

```sh
docker build -t race-condition-lab .
# Set DB_HOST, DB_PORT, DB_NAME, DB_USER, DB_PASSWORD to your dedicated database.
docker run --rm -p 8088:8088 --env-file .env race-condition-lab
```

`DB_HOST`, `DB_PORT`, and `DB_NAME` can construct the JDBC URL automatically; `JDBC_URL` overrides them. Inside containers the database host must be reachable from that container, not the host's `localhost`.

For a hosted demo, deploy the Java service and a dedicated PostgreSQL database. Set the JDBC connection variables and production database credentials through your host. The JDBC user needs table creation and DML permissions in its dedicated database/schema. Use TLS as required by the database provider. Ensure the reverse proxy passes streaming responses without buffering; Vercel static hosting alone cannot execute this Java backend.

The included Compose credentials are for local development only. For a public installation, use HTTPS and put a per-IP request limit in front of the experiment endpoint. The service limits active experiments but does not implement per-user quotas. Results are ephemeral and the interface is not a booking system.

## Validation

`sh scripts/test.sh` runs 16 checks against PostgreSQL: each strategy with 2, 5, and 12 buyers; event/result agreement; ordered event streams; coordinated reads; independent simultaneous runs; and invalid setting rejection. HTTP behavior can additionally be checked against a running server with:

```sh
python3 scripts/test_http.py
```

Browser smoke checklist: run all four approaches, change sliders, inspect the event log, copy SQL/setup, export JSON, toggle theme, and test a narrow viewport. Source: [akarshiev/race-condition-lab](https://github.com/akarshiev/race-condition-lab). A public demo URL will be added once the hosting deployment is verified.

## Sources

Concurrency behavior: [PostgreSQL transaction isolation](https://www.postgresql.org/docs/17/transaction-iso.html) and [explicit locking](https://www.postgresql.org/docs/17/explicit-locking.html). Visual inspiration: [Designed to Scale](https://designed-to-scale.vercel.app/). This project uses its own interface, implementation, and content.

## License

MIT — see [LICENSE](LICENSE).
