# Verification record

Validation performed on this overhaul:

```text
npm test -w @jobyard/web         passed (5 tests)
npm test -w @jobyard/api         passed (9 tests)
npm test -w @jobyard/worker      passed (13 tests)
npm run build -w @jobyard/api    passed
npm run build -w @jobyard/worker passed
npm run build -w @jobyard/web    passed
git diff --check                 passed
```

The web suite exercises initial aggregate loading, queue mutation wiring, log inspection, conditional retry enablement, status filtering, drawer dismissal, sign-out token cleanup, login busy state, and invalid-token recovery.

The API suite exercises malformed filters, unsafe pagination, idempotency collisions, duplicate users/projects/queues, foreign-project retry policies, retry-state races, and unauthorized CORS origins. It mocks only the database boundary and otherwise invokes the real Express middleware and routes.

The worker suite exercises empty claims, concurrent-safe SQL shape, execution recording, ownership checks, completion conflicts, capped retry strategies, DLQ upserts, stale reclaim behavior, webhook protocol/host allowlists, timeout failure handling, and successful JSON delivery.

No live PostgreSQL service was required by the automated tests. For full infrastructure validation, run Docker Compose, apply `db/001_initial.sql`, start all three processes, submit a job, and observe its execution and dashboard state.
