import { Router } from 'express';
import { AppError } from '../lib/errors.js';
import { z } from 'zod';
import { asyncHandler } from '../lib/async.js';
import { pool } from '../lib/db.js';
import { requireAuth } from '../middleware/auth.js';
import { requireProjectAccess } from '../services/access.js';

export const projectRouter = Router();
projectRouter.use(requireAuth);

projectRouter.get('/', asyncHandler(async (req, res) => {
  const result = await pool.query(
    `select p.* from projects p join organization_members m on m.organization_id = p.organization_id
     where m.user_id=$1 order by p.created_at desc`, [req.userId]
  );
  res.json({ data: result.rows });
}));

projectRouter.post('/', asyncHandler(async (req, res) => {
  const input = z.object({ organizationId: z.string().uuid(), name: z.string().min(2), slug: z.string().regex(/^[a-z0-9-]+$/) }).parse(req.body);
  const membership = await pool.query('select 1 from organization_members where organization_id=$1 and user_id=$2', [input.organizationId, req.userId]);
  if (!membership.rowCount) return res.status(404).json({ error: 'organization_not_found' });
  try {
    const created = await pool.query('insert into projects(organization_id,name,slug) values($1,$2,$3) returning *', [input.organizationId, input.name, input.slug]);
    res.status(201).json(created.rows[0]);
  } catch (error: unknown) {
    if (isUniqueViolation(error)) throw new AppError(409, 'project_slug_already_exists');
    throw error;
  }
}));

function isUniqueViolation(error: unknown): error is { code: string } {
  return typeof error === 'object' && error !== null && 'code' in error && (error as { code?: string }).code === '23505';
}

projectRouter.get('/:projectId/overview', asyncHandler(async (req, res) => {
  await requireProjectAccess(req.userId!, req.params.projectId);
  const [queues, statusCounts, throughput] = await Promise.all([
    pool.query('select q.*, count(j.id) filter (where j.status in (\'queued\',\'scheduled\')) as pending from queues q left join jobs j on j.queue_id=q.id where q.project_id=$1 group by q.id order by q.name', [req.params.projectId]),
    pool.query('select status, count(*) from jobs j join queues q on q.id=j.queue_id where q.project_id=$1 group by status', [req.params.projectId]),
    pool.query("select date_trunc('hour', completed_at) as hour, count(*) from jobs j join queues q on q.id=j.queue_id where q.project_id=$1 and completed_at > now() - interval '24 hours' group by 1 order by 1", [req.params.projectId])
  ]);
  res.json({ queues: queues.rows, statuses: statusCounts.rows, throughput: throughput.rows });
}));
