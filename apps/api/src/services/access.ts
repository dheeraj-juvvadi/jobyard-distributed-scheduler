import { pool } from '../lib/db.js';
import { AppError } from '../lib/errors.js';

export async function requireProjectAccess(userId: string, projectId: string) {
  const { rowCount } = await pool.query(
    `select 1 from projects p join organization_members m on m.organization_id = p.organization_id
     where p.id = $1 and m.user_id = $2`, [projectId, userId]
  );
  if (!rowCount) throw new AppError(404, 'project_not_found');
}

export async function requireQueueAccess(userId: string, queueId: string) {
  const result = await pool.query(
    `select q.* from queues q join projects p on p.id = q.project_id
     join organization_members m on m.organization_id = p.organization_id
     where q.id = $1 and m.user_id = $2`, [queueId, userId]
  );
  if (!result.rowCount) throw new AppError(404, 'queue_not_found');
  return result.rows[0];
}
