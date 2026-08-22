import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../lib/db.js';
import { asyncHandler } from '../lib/async.js';
import { AppError } from '../lib/errors.js';
import { requireAuth } from '../middleware/auth.js';
import { requireProjectAccess } from '../services/access.js';

const projectId = z.string().uuid();

export const workerRouter = Router();
workerRouter.use(requireAuth);
workerRouter.get('/projects/:projectId/workers', asyncHandler(async (req, res) => {
  await requireProjectAccess(req.userId!, req.params.projectId);
  if (!projectId.safeParse(req.params.projectId).success) {
    throw new AppError(404, 'project_not_found');
  }
  const result = await pool.query(
    `select w.*, h.active_jobs, h.recorded_at as heartbeat_at from workers w
     left join worker_heartbeats h on h.worker_id=w.id
     where exists (select 1 from job_executions e join jobs j on j.id=e.job_id join queues q on q.id=j.queue_id where e.worker_id=w.id and q.project_id=$1)
     or w.last_seen_at > now() - interval '5 minutes' order by w.last_seen_at desc`, [req.params.projectId]
  );
  res.json({ data: result.rows });
}));
