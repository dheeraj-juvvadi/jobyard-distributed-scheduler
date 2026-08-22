# Jobyard Distributed Scheduler

Jobyard is a transactional job control plane for distributed workers. PostgreSQL is the source of truth for queue configuration, scheduling, ownership, retries, execution history, and dead-letter recovery. The API enforces organization-scoped access and bounded validation; the worker claims rows atomically; the mission-control dashboard exposes live operational state without bypassing the API.

## Architecture

```text
Dashboard -> API -> PostgreSQL
Worker    -> PostgreSQL -> External task handler
```

- The API owns authentication, authorization, validation, project and queue administration, job submission, retries, logs, and worker visibility.
- The worker owns schedule materialization, atomic claim transitions, payload execution, completion, retry backoff, dead-letter movement, heartbeat reporting, graceful drain, and stale lease recovery.
- PostgreSQL arbitrates concurrent access. Claiming uses a transaction with row locking and `SKIP LOCKED`; external work runs outside the claim transaction.

## Core guarantees

- **Scoped access:** every authenticated read and mutation is constrained by organization membership.
- **Atomic claiming:** one due job is selected, claimed, recorded as an execution, logged, and transitioned to running in one transaction.
- **Queue concurrency:** the claim query counts active jobs per queue before selecting another item.
- **Ownership safety:** completion and failure updates require both the job state and `claimed_by_worker_id` to remain owned by the calling worker.
- **Retry semantics:** failed attempts use fixed, linear, or exponential delay policies with bounded maximum delays.
- **Dead-letter recovery:** exhausted jobs are moved to the DLQ with upsert semantics so a later retry can clear recovery state transactionally.
- **At-least-once delivery:** a worker crash after an external side effect can result in redelivery. Producers should supply idempotency keys and downstream handlers should accept stable job identifiers.
- **Controlled browser origins:** CORS uses an explicit allowlist from `CORS_ORIGIN`.

## Dashboard

The dark mission-control interface provides:

- Project selection and sign-in persistence with explicit invalid-token handling.
- Queue pause and resume controls with per-control busy state.
- Job stream filtering by monitored queue and lifecycle status.
- Retry actions enabled only for failed or dead-lettered jobs.
- Inspection drawer for execution logs with accessible close controls.
- Worker fleet health, draining indicators, polling status, relative timestamps, keyboard-visible focus, reduced-motion support, and responsive layout.

## Local workflow

1. Copy `.env.example` to `.env`.
2. Start PostgreSQL: `docker compose up -d`.
3. Install dependencies: `npm install`.
4. Apply schema: `npm run db:migrate`.
5. Run services in separate terminals:
   ```bash
   npm run dev:api
   npm run dev:worker
   npm run dev:web
   ```

The API listens on `http://localhost:3000` and the dashboard on Vite's default `http://localhost:5173`.

Register the first account:

```bash
curl -X POST http://localhost:3000/v1/auth/register \
  -H 'content-type: application/json' \
  -d '{"email":"dev@example.com","password":"correct-horse-battery-staple","name":"Dev"}'
```

Send subsequent requests with `Authorization: Bearer <token>`. Request shapes are documented in [docs/api.md](docs/api.md).

## Configuration

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL` | PostgreSQL connection string. |
| `JWT_SECRET` | Required strong signing secret outside local development. |
| `CORS_ORIGIN` | Comma-separated browser origin allowlist; `*` enables all origins explicitly. |
| `LOG_LEVEL` | Pino level, defaulting to `info`. |
| `WORKER_NAME` | Stable worker identity used for restart-safe registration. |
| `WORKER_CONCURRENCY` | Bounded parallel slots, default `5`. |
| `WORKER_STALE_SECONDS` | Lease age before abandoned jobs are reclaimed. |
| `WEBHOOK_ALLOWED_HOSTS` | Comma-separated egress hosts; empty permits HTTP and HTTPS targets. |
| `WEBHOOK_TIMEOUT_MS` | Webhook timeout, default `10000`. |
| `DATABASE_POOL_MAX` | Worker connection pool ceiling, default `10`. |

## Validation

Install dependencies, then run the complete workspace check:

```bash
npm test
npm run build -w @jobyard/api
npm run build -w @jobyard/worker
npm run build -w @jobyard/web
```

The suites cover scheduler claim/complete/fail/reclaim behavior, webhook protocol and host policy, Express request handling, validation and pagination boundaries, idempotent duplicates, uniqueness conflicts, cross-project retry-policy isolation, retry races, CORS rejection, and dashboard interaction states.

## Operational boundary

The bundled runner executes webhook-style payloads. A production deployment should add per-project credential storage and encryption, payload schema versioning, egress rate limits, audit retention, metrics, tracing, alerting, and database maintenance jobs. See [docs/design-decisions.md](docs/design-decisions.md) for trade-offs.
