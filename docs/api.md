# API reference

All authenticated endpoints require `Authorization: Bearer <token>`. Validation failures return HTTP 400 with `error: invalid_request` and structured details. Authorization misses normally return HTTP 404 to avoid revealing resource existence. Collection responses include `data`, `page`, and `limit` where pagination applies.

| Method | Path | Purpose |
| --- | --- | --- |
| POST | `/v1/auth/register` | Create user, personal organization, membership, and token. |
| POST | `/v1/auth/login` | Exchange credentials for a twelve-hour token. |
| GET | `/v1/projects` | List member projects. |
| POST | `/v1/projects` | Create a project after membership verification. |
| GET | `/v1/projects/:projectId/overview` | Queue counts, status totals, and 24-hour throughput. |
| POST | `/v1/projects/:projectId/queues` | Create a queue. Duplicate names return HTTP 409. |
| PATCH | `/v1/queues/:queueId` | Pause or resume and tune priority or concurrency. |
| POST | `/v1/projects/:projectId/retry-policies` | Create fixed, linear, or exponential policy. |
| GET | `/v1/jobs` | Paginated jobs across authorized queues; optional `status`. |
| GET/POST | `/v1/queues/:queueId/jobs` | Explore or enqueue jobs. |
| POST | `/v1/queues/:queueId/jobs/batch` | Atomically enqueue 1 to 500 jobs. |
| POST | `/v1/queues/:queueId/schedules` | Validate cron and create recurring work. |
| POST | `/v1/jobs/:jobId/retry` | Requeue failed or DLQ work; stale state returns HTTP 409. |
| GET | `/v1/jobs/:jobId/logs` | Read ordered execution logs. |
| GET | `/v1/projects/:projectId/workers` | Observe registered workers and heartbeats. |

## Enqueue a delayed idempotent job

```json
POST /v1/queues/:queueId/jobs
{
  "payload": {
    "endpoint": "https://example.test/hooks/report",
    "body": { "reportId": "r_42" }
  },
  "priority": 10,
  "runAt": "2026-08-01T09:00:00Z",
  "idempotencyKey": "report-r_42",
  "maxAttempts": 5
}
```

A unique `(queue_id, idempotency_key)` collision returns HTTP 200 with the existing job and `duplicate: true`. Jobs without `runAt` start queued; future values start scheduled. Payload limits are 1 to 50 attempts and priorities from `-10000` to `10000`.

## Create and attach a retry policy

```json
POST /v1/projects/:projectId/retry-policies
{
  "name": "network-safe",
  "strategy": "exponential",
  "maxAttempts": 5,
  "baseDelaySeconds": 15,
  "maxDelaySeconds": 3600
}
```

Then pass `retryPolicyId` when creating a queue. A policy belonging to a different project returns HTTP 409 with `retry_policy_not_in_project`.

## Lifecycle errors

- `authentication_required` / `invalid_token`: missing or invalid bearer token.
- `project_not_found`, `queue_not_found`, `job_not_found`: absent or outside membership scope.
- `queue_name_already_exists`, `project_slug_already_exists`, `email_already_exists`: uniqueness conflict.
- `job_is_not_retryable`, `job_state_changed`: recoverable-state race or invalid retry source.
- `origin_not_allowed`: browser origin not present in `CORS_ORIGIN`.
