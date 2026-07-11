# API reference

All authenticated endpoints need `Authorization: Bearer <token>`. Errors are JSON with an `error` code; collection endpoints use `data` and support bounded pagination.

| Method | Path | Purpose |
| --- | --- | --- |
| POST | `/v1/auth/register` | Create a user and personal organization |
| POST | `/v1/auth/login` | Receive an access token |
| GET/POST | `/v1/projects` | List or create projects |
| GET | `/v1/projects/:projectId/overview` | Dashboard data |
| POST | `/v1/projects/:projectId/queues` | Create a queue |
| PATCH | `/v1/queues/:queueId` | Pause, resume, or tune a queue |
| POST | `/v1/projects/:projectId/retry-policies` | Create a retry policy |
| GET/POST | `/v1/queues/:queueId/jobs` | Explore or enqueue jobs |
| POST | `/v1/queues/:queueId/jobs/batch` | Enqueue up to 500 jobs atomically |
| POST | `/v1/queues/:queueId/schedules` | Create a recurring cron job |
| POST | `/v1/jobs/:jobId/retry` | Requeue a failed or DLQ job |
| GET | `/v1/jobs/:jobId/logs` | Read execution logs |
| GET | `/v1/projects/:projectId/workers` | Worker health |

Create a delayed job:

```json
POST /v1/queues/:queueId/jobs
{
  "payload": { "endpoint": "https://example.test/hooks/report", "body": { "reportId": "r_42" } },
  "runAt": "2026-08-01T09:00:00Z",
  "idempotencyKey": "report-r_42",
  "maxAttempts": 5
}
```

Create an exponential retry policy:

```json
POST /v1/projects/:projectId/retry-policies
{ "name": "network-safe", "strategy": "exponential", "maxAttempts": 5, "baseDelaySeconds": 15, "maxDelaySeconds": 3600 }
```
