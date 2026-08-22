import type { PoolClient } from 'pg';

export type RetryStrategy = 'fixed' | 'linear' | 'exponential';

export type ClaimedJob = {
  id: string;
  queue_id: string;
  payload: Record<string, unknown>;
  attempts: number;
  max_attempts: number;
  claimed_by_worker_id?: string | null;
  strategy: RetryStrategy | null;
  base_delay_seconds: number | null;
  max_delay_seconds: number | null;
};

export type DatabaseClient = Pick<PoolClient, 'query'>;

export type JobRunner = {
  claimNextJob(workerId: string): Promise<ClaimedJob | undefined>;
  finish(job: ClaimedJob): Promise<void>;
  fail(job: ClaimedJob, error: Error): Promise<void>;
  reclaimAbandonedJobs(staleSeconds?: number): Promise<number>;
};

export function isRetryExhausted(job: ClaimedJob) {
  return job.attempts >= job.max_attempts;
}

export function retryDelaySeconds(job: ClaimedJob) {
  const base = job.base_delay_seconds ?? 30;
  const maximum = job.max_delay_seconds ?? 3600;
  const strategy = job.strategy ?? 'exponential';
  if (base < 0 || maximum < base || job.attempts < 1) throw new RangeError('invalid retry delay configuration');
  const multiplier = strategy === 'fixed' ? 1 : strategy === 'linear' ? job.attempts : Math.min(2 ** (job.attempts - 1), Number.MAX_SAFE_INTEGER / base);
  return Math.min(Math.floor(base * multiplier), maximum);
}

export function createJobRunner(db: { connect(): Promise<PoolClient> }, now: () => Date = () => new Date()): JobRunner {
  function assertOwned(job: ClaimedJob) {
    if (!job.claimed_by_worker_id) throw new Error('job_not_owned_by_worker');
  }

  async function claimNextJob(workerId: string): Promise<ClaimedJob | undefined> {
    const client = await db.connect();
    try {
      await client.query('begin');
      const result = await client.query<ClaimedJob>(`
        with selected as (
        select j.id from jobs j
        join queues q on q.id=j.queue_id
        where j.status in ('queued','scheduled') and j.run_at <= now() and q.paused_at is null
          and (select count(*) from jobs active
               where active.queue_id=q.id and active.status in ('claimed','running')) < q.concurrency_limit
        order by q.priority desc, j.priority desc, j.run_at, j.created_at
        for update of j skip locked limit 1
        ), locked as (
          update jobs j set status='claimed', claimed_by_worker_id=$1, claimed_at=now(), attempts=j.attempts + 1, updated_at=now()
          from selected s where j.id=s.id returning j.*
        ), policy as (
          select q.retry_policy_id, rp.strategy, rp.base_delay_seconds, rp.max_delay_seconds
          from queues q left join retry_policies rp on rp.id=q.retry_policy_id
          where q.id=(select queue_id from locked)
        )
        select l.*, p.strategy, p.base_delay_seconds, p.max_delay_seconds
        from locked l cross join policy p`,
        [workerId],
      );
      if (!result.rowCount) {
        await client.query('commit');
        return undefined;
      }
      const job = result.rows[0];
      await client.query(
        `insert into job_executions(job_id,worker_id,attempt,status) values($1,$2,$3,'running')`,
        [job.id, workerId, job.attempts],
      );
      await client.query(`insert into job_logs(job_id,level,message) values($1,'info','Job claimed by worker')`, [job.id]);
      await client.query(
        `update jobs set status='running', started_at=coalesce(started_at,now()), updated_at=now()
         where id=$1 and status='claimed' and claimed_by_worker_id=$2`,
        [job.id, workerId],
      );
      await client.query('commit');
      return job;
    } catch (error) {
      await client.query('rollback');
      throw error;
    } finally {
      client.release();
    }
  }

  async function finish(job: ClaimedJob) {
    assertOwned(job);
    const client = await db.connect();
    try {
      await client.query('begin');
      const completed = await client.query(
        `update jobs set status='completed', completed_at=now(), claimed_by_worker_id=null, updated_at=now()
         where id=$1 and status in ('claimed','running') and claimed_by_worker_id=$2
         returning id`,
        [job.id, job.claimed_by_worker_id],
      );
      if (!completed.rowCount) throw new Error('job_no_longer_owned');
      await client.query(
        `update job_executions set status='completed', finished_at=now(),
         duration_ms=greatest(0, extract(epoch from(now()-started_at))*1000)::int
         where job_id=$1 and attempt=$2 and status='running'`,
        [job.id, job.attempts],
      );
      await client.query(`insert into job_logs(job_id,level,message) values($1,'info','Job completed')`, [job.id]);
      await client.query('commit');
    } catch (error) {
      await client.query('rollback');
      throw error;
    } finally {
      client.release();
    }
  }

  async function fail(job: ClaimedJob, error: Error) {
    const exhausted = isRetryExhausted(job);
    assertOwned(job);
    const client = await db.connect();
    try {
      await client.query('begin');
      if (exhausted) {
        const deadLettered = await client.query(
          `update jobs set status='dead_lettered', last_error=$2, claimed_by_worker_id=null, claimed_at=null, updated_at=now()
           where id=$1 and status in ('claimed','running') returning id`,
          [job.id, error.message],
        );
        if (!deadLettered.rowCount) throw new Error('job_no_longer_owned');
        await client.query(
          `insert into dead_letter_queue_entries(job_id,queue_id,reason) values($1,$2,$3)
           on conflict(job_id) do update set reason=excluded.reason, moved_at=now(), retried_at=null`,
          [job.id, job.queue_id, error.message],
        );
      } else {
        const delayed = retryDelaySeconds(job);
        const retried = await client.query(
          `update jobs set status='scheduled', run_at=now() + ($2 * interval '1 second'), last_error=$3,
           claimed_by_worker_id=null, claimed_at=null, updated_at=now()
           where id=$1 and status in ('claimed','running') returning id`,
          [job.id, delayed, error.message],
        );
        if (!retried.rowCount) throw new Error('job_no_longer_owned');
      }
      await client.query(
        `update job_executions set status='failed', finished_at=now(),
         duration_ms=greatest(0, extract(epoch from(now()-started_at))*1000)::int, error=$3
         where job_id=$1 and attempt=$2 and status='running'`,
        [job.id, job.attempts, error.message],
      );
      await client.query(
        `insert into job_logs(job_id,level,message,metadata) values($1,'error',$2,$3::jsonb)`,
        [job.id, exhausted ? 'Job moved to dead letter queue' : 'Job failed and was scheduled for retry', JSON.stringify({ error: error.message })],
      );
      await client.query('commit');
    } catch (failure) {
      await client.query('rollback');
      throw failure;
    } finally {
      client.release();
    }
  }

  async function reclaimAbandonedJobs(staleSeconds = 90) {
    const client = await db.connect();
    try {
      await client.query('begin');
      const reclaimed = await client.query<{ id: string }>(
        `with stale as (
           update jobs j set status='queued', claimed_by_worker_id=null, claimed_at=null, updated_at=now()
           from workers w
           where j.claimed_by_worker_id=w.id and j.status in ('claimed','running')
             and w.last_seen_at < now() - ($1 * interval '1 second')
           returning j.id, j.claimed_by_worker_id, j.attempts
         )
         select id from stale`, [staleSeconds],
      );
      for (const row of reclaimed.rows) {
        await client.query(
          `update job_executions set status='failed', finished_at=now(), error='worker lease expired'
           where job_id=$1 and status='running'`, [row.id],
        );
        await client.query(
          `insert into job_logs(job_id,level,message,metadata) values($1,'warn','Abandoned job reclaimed after worker lease expiry',$2::jsonb)`,
          [row.id, JSON.stringify({ staleSeconds })],
        );
      }
      await client.query('commit');
      return reclaimed.rowCount ?? 0;
    } catch (error) {
      await client.query('rollback');
      throw error;
    } finally {
      client.release();
    }
  }

  return { claimNextJob, finish, fail, reclaimAbandonedJobs };
}

export async function runPayload(job: ClaimedJob, allowedHosts?: string[], fetchImpl: typeof fetch = fetch) {
  if (job.payload.fail === true) throw new Error('The job payload requested a failure');
  const endpoint = job.payload.endpoint;
  if (endpoint === undefined) return;
  if (typeof endpoint !== 'string') throw new Error('Webhook endpoint must be a string');
  const url = new URL(endpoint);
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Webhook endpoint must use HTTP or HTTPS');
  if (allowedHosts && !allowedHosts.includes(url.hostname)) throw new Error(`Webhook host ${url.hostname} is not allowed`);
  const timeoutMs = Number(process.env.WEBHOOK_TIMEOUT_MS ?? 10_000);
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new Error('Webhook timeout must be positive');
  const response = await fetchImpl(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(job.payload.body ?? {}),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) throw new Error(`Webhook returned ${response.status}`);
}
