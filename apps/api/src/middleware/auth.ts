import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { AppError } from '../lib/errors.js';

declare global { namespace Express { interface Request { userId?: string } } }

export function requireAuth(req: Request, _res: Response, next: NextFunction) {
  const token = req.header('authorization')?.replace(/^Bearer\s+/i, '');
  if (!token) return next(new AppError(401, 'authentication_required'));
  try {
    req.userId = (jwt.verify(token, process.env.JWT_SECRET!) as { sub: string }).sub;
    next();
  } catch { next(new AppError(401, 'invalid_token')); }
}

export function issueToken(userId: string) {
  return jwt.sign({ sub: userId }, process.env.JWT_SECRET!, { expiresIn: '12h' });
}
