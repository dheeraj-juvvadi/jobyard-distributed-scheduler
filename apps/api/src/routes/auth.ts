import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { pool, transaction } from '../lib/db.js';
import { AppError } from '../lib/errors.js';
import { issueToken } from '../middleware/auth.js';

const credentials = z.object({ email: z.string().email(), password: z.string().min(8), name: z.string().min(2).optional() });
export const authRouter = Router();

authRouter.post('/register', async (req, res) => {
  const input = credentials.extend({ name: z.string().min(2) }).parse(req.body);
  const passwordHash = await bcrypt.hash(input.password, 12);
  const createdAccount = await transaction(async (client) => {
    const created = await client.query('insert into users(email, password_hash, name) values($1,$2,$3) returning id,email,name', [input.email, passwordHash, input.name]);
    const organization = await client.query("insert into organizations(name) values($1) returning id", [`${input.name}'s workspace`]);
    await client.query("insert into organization_members(organization_id, user_id, role) values($1,$2,'owner')", [organization.rows[0].id, created.rows[0].id]);
    return { user: created.rows[0], organization: organization.rows[0] };
  });
  res.status(201).json({ ...createdAccount, token: issueToken(createdAccount.user.id) });
});

authRouter.post('/login', async (req, res) => {
  const input = credentials.pick({ email: true, password: true }).parse(req.body);
  const result = await pool.query('select id,email,name,password_hash from users where email=$1', [input.email]);
  const user = result.rows[0];
  if (!user || !(await bcrypt.compare(input.password, user.password_hash))) throw new AppError(401, 'invalid_credentials');
  res.json({ user: { id: user.id, email: user.email, name: user.name }, token: issueToken(user.id) });
});
