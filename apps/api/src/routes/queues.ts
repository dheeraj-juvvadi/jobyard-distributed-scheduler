import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../lib/async.js';
import { pool } from '../lib/db.js';
import { AppError } from '../lib/errors.js';
import { requireAuth } from '../middleware/auth.js';
import { requireProjectAccess, requireQueueAccess } from '../services/access.js';

export const queueRouter = Router();
queueRouter.use(requireAuth);

queueRouter.post('/projects/:projectId/queues', asyncHandler(async (req, res) => {
  await requireProjectAccess(req.userId!, req.params.projectId);
  const input = z.object({ name: z.string().min(2), priority: z.number().int().default(0), concurrencyLimit: z.number().int().min(1).max(100).default(10), retryPolicyId: z.string().uuid().nullable().optional() }).parse(req.body);
  if (input.retryPolicyId) {
    const policy = await pool.query('select 1 from retry_policies where id=$1 and project_id=$2', [input.retryPolicyId, req.params.projectId]);
    if (!policy.rowCount) throw new AppError(409, 'retry_policy_not_in_project');
  }
  try {
    const result = await pool.query('insert into queues(project_id,name,priority,concurrency_limit,retry_policy_id) values($1,$2,$3,$4,$5) returning *', [req.params.projectId, input.name, input.priority, input.concurrencyLimit, input.retryPolicyId ?? null]);
    res.status(201).json(result.rows[0]);
  } catch (error: unknown) {
    if (isUniqueViolation(error)) throw new AppError(409, 'queue_name_already_exists');
    throw error;
  }
}));

function isUniqueViolation(error: unknown): error is { code: string } {
  return typeof error === 'object' && error !== null && 'code' in error && (error as { code?: string }).code === '23505';
}

queueRouter.patch('/queues/:queueId', asyncHandler(async (req, res) => {
  const queue = await requireQueueAccess(req.userId!, req.params.queueId);
  const input = z.object({ paused: z.boolean().optional(), concurrencyLimit: z.number().int().min(1).max(100).optional(), priority: z.number().int().optional() }).parse(req.body);
  const result = await pool.query(
    `update queues set paused_at = case when $2::boolean then coalesce(paused_at, now()) else null end,
     concurrency_limit=coalesce($3, concurrency_limit), priority=coalesce($4, priority) where id=$1 returning *`,
    [queue.id, input.paused ?? Boolean(queue.paused_at), input.concurrencyLimit ?? null, input.priority ?? null]
  );
  res.json(result.rows[0]);
}));
