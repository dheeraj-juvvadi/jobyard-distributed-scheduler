import { Router } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { CronExpressionParser } from 'cron-parser';
import { pool, transaction } from '../lib/db.js';
import { AppError } from '../lib/errors.js';
import { requireAuth } from '../middleware/auth.js';
import { asyncHandler } from '../lib/async.js';
import { requireProjectAccess, requireQueueAccess } from '../services/access.js';

const jobStatus = z.enum(['queued', 'scheduled', 'claimed', 'running', 'completed', 'failed', 'dead_lettered']);
const jobInput = z.object({
  payload: z.record(z.unknown()).default({}),
  priority: z.number().int().min(-10_000).max(10_000).default(0),
  runAt: z.coerce.date().optional(),
  idempotencyKey: z.string().min(1).max(128).optional(),
  maxAttempts: z.number().int().min(1).max(50).default(3),
}).refine(job => !job.runAt || Number.isFinite(job.runAt.getTime()), { path: ['runAt'], message: 'must be a valid date' });
export const jobRouter = Router();
jobRouter.use(requireAuth);

const queueJobsQuery = z.object({
  status: jobStatus.optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

function initialJobStatus(runAt?: Date) {
  return runAt && runAt.getTime() > Date.now() ? 'scheduled' : 'queued';
}

function isUniqueViolation(error: unknown): error is { code: string } {
  return typeof error === 'object' && error !== null && 'code' in error && (error as { code?: string }).code === '23505';
}

async function insertJob(client: PoolClient, queueId: string, job: z.infer<typeof jobInput>) {
  const { rows } = await client.query(
    `insert into jobs(queue_id,status,priority,payload,idempotency_key,run_at,max_attempts)
     values($1,$2,$3,$4::jsonb,$5,$6,$7) returning *`,
    [queueId, initialJobStatus(job.runAt), job.priority, JSON.stringify(job.payload), job.idempotencyKey ?? null, job.runAt ?? new Date(), job.maxAttempts],
  );
  return rows[0];
}

jobRouter.get('/jobs', asyncHandler(async (req, res) => {
  const input = queueJobsQuery.parse(req.query);
  const result = await pool.query(
    `select j.* from jobs j join queues q on q.id=j.queue_id
     join projects p on p.id=q.project_id join organization_members m on m.organization_id=p.organization_id
     where m.user_id=$1 ${input.status ? 'and j.status=$2' : ''}
     order by j.created_at desc limit $3 offset $4`,
    input.status ? [req.userId, input.status, input.limit, (input.page - 1) * input.limit] : [req.userId, input.limit, (input.page - 1) * input.limit],
  );
  res.json({ data: result.rows, page: input.page, limit: input.limit });
}));

jobRouter.get('/queues/:queueId/jobs', asyncHandler(async (req, res) => {
  const queue = await requireQueueAccess(req.userId!, req.params.queueId);
  const input = queueJobsQuery.parse(req.query);
  const result = await pool.query(
    `select * from jobs where queue_id = $1 ${input.status ? 'and status = $2' : ''}
     order by created_at desc limit ${input.status ? 3 : 2} offset ${input.status ? 4 : 3}`,
    input.status ? [queue.id, input.status, input.limit, (input.page - 1) * input.limit] : [queue.id, input.limit, (input.page - 1) * input.limit],
  );
  res.json({ data: result.rows, page: input.page, limit: input.limit });
}));

jobRouter.post('/queues/:queueId/jobs', asyncHandler(async (req, res) => {
  const queue = await requireQueueAccess(req.userId!, req.params.queueId);
  const input = jobInput.parse(req.body);
  try {
    const created = await transaction(client => insertJob(client, queue.id, input));
    return res.status(201).json(created);
  } catch (error: unknown) {
    if (!isUniqueViolation(error) || !input.idempotencyKey) throw error;
    const existing = await pool.query('select * from jobs where queue_id=$1 and idempotency_key=$2', [queue.id, input.idempotencyKey]);
    return res.status(200).json({ ...existing.rows[0], duplicate: true });
  }
}));

jobRouter.post('/queues/:queueId/jobs/batch', asyncHandler(async (req, res) => {
  const queue = await requireQueueAccess(req.userId!, req.params.queueId);
  const { jobs } = z.object({ jobs: z.array(jobInput).min(1).max(500) }).parse(req.body);
  const created = await transaction(async client => {
    const rows: unknown[] = [];
    for (const job of jobs) rows.push(await insertJob(client, queue.id, job));
    return rows;
  });
  res.status(201).json({ data: created });
}));

jobRouter.post('/queues/:queueId/schedules', asyncHandler(async (req, res) => {
  const queue = await requireQueueAccess(req.userId!, req.params.queueId);
  const input = z.object({ cron: z.string().min(9).max(128), payload: z.record(z.unknown()).default({}), nextRunAt: z.coerce.date() }).parse(req.body);
  try {
    CronExpressionParser.parse(input.cron);
  } catch {
    throw new AppError(400, 'invalid_cron_expression');
  }
  if (Number.isNaN(input.nextRunAt.getTime())) throw new AppError(400, 'invalid_next_run_at');
  const result = await pool.query(
    'insert into scheduled_jobs(queue_id,cron_expression,payload,next_run_at) values($1,$2,$3::jsonb,$4) returning *',
    [queue.id, input.cron, JSON.stringify(input.payload), input.nextRunAt],
  );
  res.status(201).json(result.rows[0]);
}));

jobRouter.post('/jobs/:jobId/retry', asyncHandler(async (req, res) => {
  const jobId = z.string().uuid().safeParse(req.params.jobId);
  if (!jobId.success) throw new AppError(404, 'job_not_found');
  const result = await pool.query(
    `select j.* from jobs j join queues q on q.id=j.queue_id
     join projects p on p.id=q.project_id join organization_members m on m.organization_id=p.organization_id
     where j.id=$1 and m.user_id=$2`, [jobId.data, req.userId],
  );
  const job = result.rows[0];
  if (!job) throw new AppError(404, 'job_not_found');
  if (!['failed', 'dead_lettered'].includes(job.status)) throw new AppError(409, 'job_is_not_retryable');
  const response = await transaction(async client => {
    const retried = await client.query(
      `update jobs set status='queued', run_at=now(), claimed_by_worker_id=null, claimed_at=null,
       completed_at=null, started_at=null, updated_at=now()
       where id=$1 and status in ('failed','dead_lettered') returning status`, [job.id],
    );
    if (!retried.rowCount) throw new AppError(409, 'job_state_changed');
    await client.query('delete from dead_letter_queue_entries where job_id=$1 and retried_at is null', [job.id]);
    return retried.rows[0].status;
  });
  res.status(202).json({ id: job.id, status: response });
}));

jobRouter.get('/jobs/:jobId/logs', asyncHandler(async (req, res) => {
  const jobId = z.string().uuid().safeParse(req.params.jobId);
  if (!jobId.success) throw new AppError(404, 'job_not_found');
  const access = await pool.query(
    `select 1 from jobs j join queues q on q.id=j.queue_id join projects p on p.id=q.project_id
     join organization_members m on m.organization_id=p.organization_id where j.id=$1 and m.user_id=$2`,
    [jobId.data, req.userId],
  );
  if (!access.rowCount) throw new AppError(404, 'job_not_found');
  const logs = await pool.query(
    `select l.*, e.worker_id, e.attempt as execution_attempt, w.name as worker_name
     from job_logs l left join job_executions e on e.id=l.execution_id left join workers w on w.id=e.worker_id
     where l.job_id=$1 order by l.created_at asc, l.id asc`, [jobId.data],
  );
  res.json({ data: logs.rows });
}));

jobRouter.post('/projects/:projectId/retry-policies', asyncHandler(async (req, res) => {
  await requireProjectAccess(req.userId!, req.params.projectId);
  const input = z.object({
    name: z.string().min(2),
    strategy: z.enum(['fixed', 'linear', 'exponential']),
    maxAttempts: z.number().int().min(1).max(50),
    baseDelaySeconds: z.number().int().min(0),
    maxDelaySeconds: z.number().int().min(0),
  }).parse(req.body);
  if (input.maxDelaySeconds < input.baseDelaySeconds) throw new AppError(400, 'max_delay_must_be_greater_than_base_delay');
  const result = await pool.query('insert into retry_policies(project_id,name,strategy,max_attempts,base_delay_seconds,max_delay_seconds) values($1,$2,$3,$4,$5,$6) returning *', [req.params.projectId, input.name, input.strategy, input.maxAttempts, input.baseDelaySeconds, input.maxDelaySeconds]);
  res.status(201).json(result.rows[0]);
}));
