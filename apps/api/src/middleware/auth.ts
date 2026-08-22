import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { AppError } from '../lib/errors.js';

declare global { namespace Express { interface Request { userId?: string } } }

export function requireAuth(req: Request, _res: Response, next: NextFunction) {
  const token = req.header('authorization')?.replace(/^Bearer\s+/i, '');
  if (!token) return next(new AppError(401, 'authentication_required'));
  try {
    req.userId = (jwt.verify(token, authSecret()) as { sub: string }).sub;
    next();
  } catch { next(new AppError(401, 'invalid_token')); }
}

export function issueToken(userId: string) {
  return jwt.sign({ sub: userId }, authSecret(), { expiresIn: '12h' });
}

export function authSecret() {
  const secret = process.env.JWT_SECRET;
  if (!secret || secret === 'replace-this-in-production') {
    throw new AppError(500, 'jwt_secret_not_configured');
  }
  return secret;
}
