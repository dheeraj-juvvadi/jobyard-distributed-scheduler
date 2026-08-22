import 'dotenv/config';
import pg from 'pg';
import pino from 'pino';
import { CronExpressionParser } from 'cron-parser';
import { createJobRunner, runPayload } from './runtime.js';

const db = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: Number(process.env.DATABASE_POOL_MAX ?? 10) });
const log = pino({ name: process.env.WORKER_NAME ?? 'worker' });
const workerName = process.env.WORKER_NAME ?? `worker-${process.pid}`;
const parallelism = Math.max(1, Math.min(100, Number.parseInt(process.env.WORKER_CONCURRENCY ?? '5', 10) || 5));
const staleSeconds = Math.max(30, Number(process.env.WORKER_STALE_SECONDS ?? 90));
const allowedHosts = process.env.WEBHOOK_ALLOWED_HOSTS?.split(',').map(host => host.trim()).filter(Boolean);
const runner = createJobRunner(db);
let workerId = '';
let stopping = false;
let active = 0;
const timers: NodeJS.Timeout[] = [];
const now = () => new Date();

function schedule(callback: () => Promise<unknown>, intervalMs: number) {
  const timer = setInterval(() => { callback().catch(error => log.error(error)); }, intervalMs);
  timer.unref();
  timers.push(timer);
}

async function register() {
  const result = await db.query(
    `insert into workers(name) values($1)
     on conflict(name) do update set last_seen_at=now(), shutting_down_at=null returning id`,
    [workerName],
  );
  workerId = result.rows[0].id;
}

async function heartbeat() {
  await db.query('update workers set last_seen_at=now() where id=$1', [workerId]);
  await db.query(
    `insert into worker_heartbeats(worker_id,active_jobs,recorded_at) values($1,$2,now())
     on conflict(worker_id) do update set active_jobs=excluded.active_jobs,recorded_at=excluded.recorded_at`,
    [workerId, active],
  );
}

async function materializeSchedules() {
  const client = await db.connect();
  try {
    await client.query('begin');
    const due = await client.query(`select * from scheduled_jobs where active and next_run_at <= now() for update skip locked`);
    for (const schedule of due.rows) {
      const next = CronExpressionParser.parse(schedule.cron_expression, { currentDate: now() }).next().toDate();
      await client.query("insert into jobs(queue_id,status,payload,run_at) values($1,'queued',$2::jsonb,now())", [schedule.queue_id, JSON.stringify(schedule.payload)]);
      await client.query('update scheduled_jobs set last_run_at=now(),next_run_at=$2 where id=$1', [schedule.id, next]);
    }
    await client.query('commit');
  } catch (error) {
    await client.query('rollback');
    log.error(error, 'could not materialize schedules');
  } finally {
    client.release();
  }
}

async function work() {
  if (stopping || active >= parallelism) return;
  const job = await runner.claimNextJob(workerId);
  if (!job) return;
  active++;
  try {
    await runPayload(job, allowedHosts);
    await runner.finish(job);
  } catch (error) {
    await runner.fail(job, error instanceof Error ? error : new Error(String(error)));
  } finally {
    active--;
    void work().catch(error => log.error(error));
  }
}

async function shutdown() {
  stopping = true;
  for (const timer of timers) clearInterval(timer);
  log.info('Waiting for active jobs to finish');
  while (active > 0) await new Promise(resolve => setTimeout(resolve, 100));
  await db.query('update workers set shutting_down_at=now(), last_seen_at=now() where id=$1', [workerId]);
  await db.end();
  process.exit(0);
}

await register();
await runner.reclaimAbandonedJobs(staleSeconds).catch(error => log.error(error));
await heartbeat();
schedule(() => heartbeat(), 15_000);
schedule(() => runner.reclaimAbandonedJobs(staleSeconds), 15_000);
schedule(materializeSchedules, 5_000);
setInterval(() => {
  for (let index = active; index < parallelism; index++) void work().catch(error => log.error(error));
}, 250).unref();
process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());
log.info({ workerId, parallelism }, 'worker started');
