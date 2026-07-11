import 'dotenv/config';
import pg from 'pg';
import pino from 'pino';
import { CronExpressionParser } from 'cron-parser';

const db = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const log = pino({ name: process.env.WORKER_NAME ?? 'worker' });
const workerName = process.env.WORKER_NAME ?? `worker-${process.pid}`;
const parallelism = Number(process.env.WORKER_CONCURRENCY ?? 5);
let workerId = '';
let stopping = false;
let active = 0;

type ClaimedJob = { id: string; queue_id: string; payload: Record<string, unknown>; attempts: number; max_attempts: number; retry_policy_id: string | null; strategy: 'fixed' | 'linear' | 'exponential' | null; base_delay_seconds: number | null; max_delay_seconds: number | null };

async function register() {
  const result = await db.query(`insert into workers(name) values($1)
    on conflict(name) do update set last_seen_at=now(), shutting_down_at=null returning id`, [workerName]);
  workerId = result.rows[0].id;
}

async function heartbeat() {
  await db.query('update workers set last_seen_at=now() where id=$1', [workerId]);
  await db.query(`insert into worker_heartbeats(worker_id,active_jobs,recorded_at) values($1,$2,now())
    on conflict(worker_id) do update set active_jobs=excluded.active_jobs,recorded_at=excluded.recorded_at`, [workerId, active]);
}

async function reclaimAbandonedJobs() {
  await db.query(`update jobs j set status='queued', claimed_by_worker_id=null, claimed_at=null, updated_at=now()
    from workers w where j.claimed_by_worker_id=w.id and j.status in ('claimed','running')
    and w.last_seen_at < now() - interval '90 seconds'`);
}

async function claimNextJob(): Promise<ClaimedJob | undefined> {
  const client = await db.connect();
  try {
    await client.query('begin');
    const result = await client.query(`
      with candidate as (
        select j.id from jobs j join queues q on q.id=j.queue_id
        where j.status in ('queued','scheduled') and j.run_at <= now() and q.paused_at is null
          and (select count(*) from jobs active where active.queue_id=q.id and active.status in ('claimed','running')) < q.concurrency_limit
        order by q.priority desc, j.priority desc, j.run_at, j.created_at
        for update of j skip locked limit 1
      )
      update jobs j set status='claimed', claimed_by_worker_id=$1, claimed_at=now(), attempts=attempts+1, updated_at=now()
      from candidate c where j.id=c.id
      returning j.*`, [workerId]);
    if (!result.rowCount) { await client.query('commit'); return; }
    const job = result.rows[0];
    const policy = await client.query('select * from retry_policies where id=(select retry_policy_id from queues where id=$1)', [job.queue_id]);
    await client.query(`insert into job_executions(job_id,worker_id,attempt,status) values($1,$2,$3,'running')`, [job.id, workerId, job.attempts]);
    await client.query(`insert into job_logs(job_id,level,message) values($1,'info','Job claimed by worker')`, [job.id]);
    await client.query("update jobs set status='running', started_at=coalesce(started_at,now()) where id=$1", [job.id]);
    await client.query('commit');
    return { ...job, ...policy.rows[0] };
  } catch (error) { await client.query('rollback'); throw error; } finally { client.release(); }
}

async function runPayload(job: ClaimedJob) {
  if (job.payload.fail === true) throw new Error('The job payload requested a failure');
  const endpoint = job.payload.endpoint;
  if (typeof endpoint === 'string') {
    const response = await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(job.payload.body ?? {}) });
    if (!response.ok) throw new Error(`Webhook returned ${response.status}`);
  }
}

function retryDelay(job: ClaimedJob) {
  const base = job.base_delay_seconds ?? 30;
  const maximum = job.max_delay_seconds ?? 3600;
  const strategy = job.strategy ?? 'exponential';
  const multiplier = strategy === 'fixed' ? 1 : strategy === 'linear' ? job.attempts : 2 ** (job.attempts - 1);
  return Math.min(base * multiplier, maximum);
}

async function finish(job: ClaimedJob) {
  await db.query(`update jobs set status='completed', completed_at=now(), claimed_by_worker_id=null, updated_at=now() where id=$1`, [job.id]);
  await db.query(`update job_executions set status='completed',finished_at=now(),duration_ms=extract(epoch from(now()-started_at))*1000 where job_id=$1 and attempt=$2`, [job.id, job.attempts]);
  await db.query(`insert into job_logs(job_id,level,message) values($1,'info','Job completed')`, [job.id]);
}

async function fail(job: ClaimedJob, error: Error) {
  const exhausted = job.attempts >= job.max_attempts;
  const client = await db.connect();
  try {
    await client.query('begin');
    if (exhausted) {
      await client.query("update jobs set status='dead_lettered', last_error=$2, claimed_by_worker_id=null, updated_at=now() where id=$1", [job.id, error.message]);
      await client.query('insert into dead_letter_queue_entries(job_id,queue_id,reason) values($1,$2,$3) on conflict(job_id) do nothing', [job.id, job.queue_id, error.message]);
    } else {
      await client.query("update jobs set status='scheduled', run_at=now() + ($2 * interval '1 second'), last_error=$3, claimed_by_worker_id=null, claimed_at=null, updated_at=now() where id=$1", [job.id, retryDelay(job), error.message]);
    }
    await client.query("update job_executions set status='failed', finished_at=now(), duration_ms=extract(epoch from(now()-started_at))*1000, error=$3 where job_id=$1 and attempt=$2", [job.id, job.attempts, error.message]);
    await client.query(`insert into job_logs(job_id,level,message,metadata) values($1,'error',$2,$3)`, [job.id, exhausted ? 'Job moved to dead letter queue' : 'Job failed and was scheduled for retry', { error: error.message }]);
    await client.query('commit');
  } catch (failure) { await client.query('rollback'); throw failure; } finally { client.release(); }
}

async function materializeSchedules() {
  const client = await db.connect();
  try {
    await client.query('begin');
    const due = await client.query(`select * from scheduled_jobs where active and next_run_at <= now() for update skip locked`);
    for (const schedule of due.rows) {
      const next = CronExpressionParser.parse(schedule.cron_expression, { currentDate: new Date() }).next().toDate();
      await client.query("insert into jobs(queue_id,status,payload,run_at) values($1,'queued',$2,now())", [schedule.queue_id, schedule.payload]);
      await client.query('update scheduled_jobs set last_run_at=now(),next_run_at=$2 where id=$1', [schedule.id, next]);
    }
    await client.query('commit');
  } catch (error) { await client.query('rollback'); log.error(error, 'could not materialize schedules'); } finally { client.release(); }
}

async function work() {
  if (stopping || active >= parallelism) return;
  const job = await claimNextJob();
  if (!job) return;
  active++;
  try { await runPayload(job); await finish(job); }
  catch (error) { await fail(job, error as Error); }
  finally { active--; }
}

async function shutdown() {
  stopping = true;
  log.info('Waiting for active jobs to finish');
  while (active) await new Promise(resolve => setTimeout(resolve, 250));
  await db.query('update workers set shutting_down_at=now(), last_seen_at=now() where id=$1', [workerId]);
  await db.end();
  process.exit(0);
}

await register();
await reclaimAbandonedJobs();
await heartbeat();
setInterval(() => void heartbeat(), 15_000);
setInterval(() => void materializeSchedules(), 5_000);
setInterval(() => { for (let i = active; i < parallelism; i++) void work(); }, 250);
process.on('SIGINT', shutdown); process.on('SIGTERM', shutdown);
log.info({ workerId, parallelism }, 'worker started');
