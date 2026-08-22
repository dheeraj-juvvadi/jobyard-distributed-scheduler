import type { NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';

export class AppError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

export function errorHandler(error: unknown, req: Request, res: Response, next: NextFunction) {
  if (res.headersSent) return next(error);
  if (error instanceof ZodError) {
    return res.status(400).json({
      error: 'invalid_request',
      details: error.issues.map(({ path, message }) => ({ path: path.join('.'), message })),
    });
  }
  if (error instanceof AppError) return res.status(error.status).json({ error: error.message });
  req.log?.error({ err: error }, 'unhandled API failure');
  return res.status(500).json({ error: 'internal_error' });
}
