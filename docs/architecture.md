# Architecture

```mermaid
flowchart LR
  UI[React dashboard] --> API[Express API]
  API --> DB[(PostgreSQL)]
  Worker[Worker process] --> DB
  Worker --> Target[Webhook / task handler]
  DB --> Worker
```

PostgreSQL is the source of truth. The API writes jobs and configuration; workers poll the same database. A worker claims one row inside a transaction with `FOR UPDATE SKIP LOCKED`, so concurrent workers skip a job already being considered. The worker then records an execution, marks the job running, and executes outside the transaction. This makes short database transactions and avoids holding locks while external code runs.

The delivery model is **at least once**. If a worker dies after a side effect but before the completed update, the job can be recovered and run again. That is an honest trade-off: exactly-once effects require cooperation from the downstream system. Callers should provide an idempotency key when enqueuing, and handlers should propagate a stable job id as their downstream idempotency key.

## Data relationships

```mermaid
erDiagram
  USERS ||--o{ ORGANIZATION_MEMBERS : belongs_to
  ORGANIZATIONS ||--o{ ORGANIZATION_MEMBERS : has
  ORGANIZATIONS ||--o{ PROJECTS : owns
  PROJECTS ||--o{ QUEUES : owns
  PROJECTS ||--o{ RETRY_POLICIES : defines
  QUEUES ||--o{ JOBS : contains
  QUEUES ||--o{ SCHEDULED_JOBS : repeats
  JOBS ||--o{ JOB_EXECUTIONS : attempts
  JOBS ||--o{ JOB_LOGS : emits
  JOBS ||--o| DEAD_LETTER_QUEUE_ENTRIES : may_move_to
  WORKERS ||--o{ JOB_EXECUTIONS : executes
  WORKERS ||--|| WORKER_HEARTBEATS : reports
```

Foreign keys cascade through ownership boundaries: deleting an organization removes its projects and queues; deleting a job removes its attempts and logs. Worker deletion uses `SET NULL` on historical executions so audit records remain useful. The claimable-jobs partial index keeps the worker’s hottest query narrow, while the queue/status and job-log indexes support the dashboard and explorer.
