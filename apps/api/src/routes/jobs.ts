import { Router } from 'express';
import { z } from 'zod';
import { CronExpressionParser } from 'cron-parser';
import { pool, transaction } from '../lib/db.js';
import { AppError } from '../lib/errors.js';
import { requireAuth } from '../middleware/auth.js';
import { requireProjectAccess, requireQueueAccess } from '../services/access.js';

const jobInput = z.object({ payload: z.record(z.unknown()).default({}), priority: z.number().int().default(0), runAt: z.coerce.date().optional(), idempotencyKey: z.string().min(1).max(128).optional(), maxAttempts: z.number().int().min(1).max(50).default(3) });
export const jobRouter = Router();
jobRouter.use(requireAuth);

jobRouter.get('/queues/:queueId/jobs', async (req, res) => {
  await requireQueueAccess(req.userId!, req.params.queueId);
  const input = z.object({ status: z.string().optional(), page: z.coerce.number().int().min(1).default(1), limit: z.coerce.number().int().min(1).max(100).default(25) }).parse(req.query);
  const filter = input.status ? 'and status = $2' : '';
  const params = input.status ? [req.params.queueId, input.status, input.limit, (input.page - 1) * input.limit] : [req.params.queueId, input.limit, (input.page - 1) * input.limit];
  const positions = input.status ? '$3 offset $4' : '$2 offset $3';
  const result = await pool.query(`select * from jobs where queue_id=$1 ${filter} order by created_at desc limit ${positions}`, params);
  res.json({ data: result.rows, page: input.page, limit: input.limit });
});

jobRouter.post('/queues/:queueId/jobs', async (req, res) => {
  await requireQueueAccess(req.userId!, req.params.queueId);
  const input = jobInput.parse(req.body);
  const status = input.runAt && input.runAt > new Date() ? 'scheduled' : 'queued';
  try {
    const result = await pool.query(
      `insert into jobs(queue_id,status,priority,payload,idempotency_key,run_at,max_attempts)
       values($1,$2,$3,$4,$5,$6,$7) returning *`,
      [req.params.queueId, status, input.priority, input.payload, input.idempotencyKey ?? null, input.runAt ?? new Date(), input.maxAttempts]
    );
    res.status(201).json(result.rows[0]);
  } catch (error: any) {
    if (error.code === '23505' && input.idempotencyKey) {
      const existing = await pool.query('select * from jobs where queue_id=$1 and idempotency_key=$2', [req.params.queueId, input.idempotencyKey]);
      return res.status(200).json({ ...existing.rows[0], duplicate: true });
    }
    throw error;
  }
});

jobRouter.post('/queues/:queueId/jobs/batch', async (req, res) => {
  await requireQueueAccess(req.userId!, req.params.queueId);
  const { jobs } = z.object({ jobs: z.array(jobInput).min(1).max(500) }).parse(req.body);
  const created = await transaction(async (client) => {
    const rows = [];
    for (const job of jobs) {
      const status = job.runAt && job.runAt > new Date() ? 'scheduled' : 'queued';
      const result = await client.query('insert into jobs(queue_id,status,priority,payload,idempotency_key,run_at,max_attempts) values($1,$2,$3,$4,$5,$6,$7) returning *', [req.params.queueId, status, job.priority, job.payload, job.idempotencyKey ?? null, job.runAt ?? new Date(), job.maxAttempts]);
      rows.push(result.rows[0]);
    }
    return rows;
  });
  res.status(201).json({ data: created });
});

jobRouter.post('/queues/:queueId/schedules', async (req, res) => {
  await requireQueueAccess(req.userId!, req.params.queueId);
  const input = z.object({ cron: z.string().min(9).max(128), payload: z.record(z.unknown()).default({}), nextRunAt: z.coerce.date() }).parse(req.body);
  try { CronExpressionParser.parse(input.cron); } catch { throw new AppError(400, 'invalid_cron_expression'); }
  const result = await pool.query('insert into scheduled_jobs(queue_id,cron_expression,payload,next_run_at) values($1,$2,$3,$4) returning *', [req.params.queueId, input.cron, input.payload, input.nextRunAt]);
  res.status(201).json(result.rows[0]);
});

jobRouter.post('/jobs/:jobId/retry', async (req, res) => {
  const result = await pool.query(`select j.* from jobs j join queues q on q.id=j.queue_id join projects p on p.id=q.project_id join organization_members m on m.organization_id=p.organization_id where j.id=$1 and m.user_id=$2`, [req.params.jobId, req.userId]);
  const job = result.rows[0];
  if (!job) throw new AppError(404, 'job_not_found');
  if (!['failed', 'dead_lettered'].includes(job.status)) throw new AppError(409, 'job_is_not_retryable');
  await transaction(async (client) => {
    await client.query("update jobs set status='queued', run_at=now(), claimed_by_worker_id=null, claimed_at=null, last_error=null, updated_at=now() where id=$1", [job.id]);
    await client.query('delete from dead_letter_queue_entries where job_id=$1', [job.id]);
  });
  res.status(202).json({ id: job.id, status: 'queued' });
});

jobRouter.get('/jobs/:jobId/logs', async (req, res) => {
  const result = await pool.query(`select l.* from job_logs l join jobs j on j.id=l.job_id join queues q on q.id=j.queue_id join projects p on p.id=q.project_id join organization_members m on m.organization_id=p.organization_id where l.job_id=$1 and m.user_id=$2 order by l.created_at`, [req.params.jobId, req.userId]);
  res.json({ data: result.rows });
});

jobRouter.post('/projects/:projectId/retry-policies', async (req, res) => {
  await requireProjectAccess(req.userId!, req.params.projectId);
  const input = z.object({ name: z.string().min(2), strategy: z.enum(['fixed', 'linear', 'exponential']), maxAttempts: z.number().int().min(1).max(50), baseDelaySeconds: z.number().int().min(0), maxDelaySeconds: z.number().int().min(0) }).parse(req.body);
  if (input.maxDelaySeconds < input.baseDelaySeconds) throw new AppError(400, 'max_delay_must_be_greater_than_base_delay');
  const result = await pool.query('insert into retry_policies(project_id,name,strategy,max_attempts,base_delay_seconds,max_delay_seconds) values($1,$2,$3,$4,$5,$6) returning *', [req.params.projectId, input.name, input.strategy, input.maxAttempts, input.baseDelaySeconds, input.maxDelaySeconds]);
  res.status(201).json(result.rows[0]);
});
