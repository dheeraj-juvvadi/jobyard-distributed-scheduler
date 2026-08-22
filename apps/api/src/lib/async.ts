import type { NextFunction, Request, RequestHandler } from 'express';

type AsyncHandler = (req: Request, res: import('express').Response, next: NextFunction) => Promise<unknown>;

export function asyncHandler(handler: AsyncHandler): RequestHandler {
  return (req, res, next) => {
    handler(req, res, next).catch(next);
  };
}

