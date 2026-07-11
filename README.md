# Jobyard

Jobyard is a small, production-inspired job platform. It keeps the important parts close to the surface: jobs are claimed in the database, workers announce their health, and every attempt has its own record and logs.

## Run it locally

1. Copy `.env.example` to `.env`.
2. Start PostgreSQL: `docker compose up -d`.
3. Install dependencies: `npm install`.
4. In separate terminals, run `npm run dev:api`, `npm run dev:worker`, and `npm run dev:web`.

The API runs at `http://localhost:3000`; the dashboard runs on Vite's default `http://localhost:5173`.

Register the first account:

```bash
curl -X POST http://localhost:3000/v1/auth/register \
  -H 'content-type: application/json' \
  -d '{"email":"dev@example.com","password":"correct-horse-battery-staple","name":"Dev"}'
```

Use the returned token as `Authorization: Bearer <token>`. Create a project with the organization id from the database or your registration response, then create a queue, and post jobs to it. See [API documentation](docs/api.md) for request shapes.

## What is deliberately included

- Users, organizations, membership-scoped projects, queues, retry policies, jobs, executions, workers, heartbeats, schedules, logs, and DLQ records.
- Immediate, delayed, recurring cron, and batch job APIs.
- Atomic `FOR UPDATE SKIP LOCKED` claiming, queue-level concurrency enforcement, idempotency keys, retries, a DLQ, and stale-worker recovery.
- A responsive dashboard that polls the project overview rather than pretending the demo needs a socket server.

## Limitations before a real production launch

Job payload execution is intentionally limited to a small webhook runner to make the boundary visible. Production code needs an allowlist or per-project egress policy, encrypted credentials, payload schema versions, rate limiting, retention jobs, and an external secrets manager. See [design decisions](docs/design-decisions.md).
