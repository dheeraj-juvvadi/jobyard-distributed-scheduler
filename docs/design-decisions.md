# Design decisions and trade-offs

## PostgreSQL queues instead of Redis

PostgreSQL is not the lowest-latency queue, but it lets job state, execution history, and queue configuration live in one transactional system. That makes the assignment’s consistency requirements easier to reason about and easier to operate. Redis would be a good later choice for very high throughput, but it would add another durability and reconciliation story before the basic correctness story is solid.

## `SKIP LOCKED` instead of application locks

The database already arbitrates writes. Claiming with `FOR UPDATE SKIP LOCKED` means competing workers do not wait on the same job and a crash releases the row lock automatically. A Redis lock would be another lease to expire, renew, and debug. The claim transition is still persisted, so a new worker can recover work from a genuinely dead worker.

## At-least-once delivery instead of an exactly-once claim

An exactly-once database update cannot make an arbitrary webhook exactly once. The worker can crash between the webhook completing and the database completion write. Pretending otherwise hides a failure mode. Jobyard makes retries explicit and provides idempotency keys so the producer and downstream handler can make duplicate effects harmless.

## Polling for the dashboard

The dashboard polls every ten seconds. Health and queue counts do not need a permanent connection in this small system, and polling keeps the UI easy to deploy. WebSockets are reasonable when operators need sub-second incident feedback or job logs streaming, but they add connection lifecycle and fan-out concerns that do not improve core job correctness.

## Minimal comments, visible intent

The code uses names such as `claimNextJob`, `materializeSchedules`, and `reclaimAbandonedJobs` instead of narrating every line. Comments would repeat what the SQL already says. The explanation lives here, where it can describe the system-level reasoning rather than clutter the execution path.
