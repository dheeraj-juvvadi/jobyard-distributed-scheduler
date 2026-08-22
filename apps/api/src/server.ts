import 'dotenv/config';
import { AppError, errorHandler } from './lib/errors.js';
import express from 'express';
import cors from 'cors';
import pino from 'pino';
import { pinoHttp } from 'pino-http';
import { authRouter } from './routes/auth.js';
import { projectRouter } from './routes/projects.js';
import { queueRouter } from './routes/queues.js';
import { jobRouter } from './routes/jobs.js';
import { workerRouter } from './routes/workers.js';

if (!process.env.JWT_SECRET || !process.env.DATABASE_URL) throw new Error('DATABASE_URL and JWT_SECRET are required');
const app = express();
app.use(cors({
  origin(origin, callback) {
    const configured = (process.env.CORS_ORIGIN ?? 'http://localhost:5173').split(',').map(value => value.trim());
    if (!origin || configured.includes('*') || configured.includes(origin)) return callback(null, true);
    return callback(new AppError(403, 'origin_not_allowed'));
  },
  methods: ['GET', 'POST', 'PATCH', 'OPTIONS'],
  allowedHeaders: ['Authorization', 'Content-Type'],
  maxAge: 86_400,
}));
app.use(express.json({ limit: '1mb' }));
app.use(pinoHttp({ logger: pino({ level: process.env.LOG_LEVEL ?? 'info' }) }));
app.get('/health', (_req, res) => res.json({ ok: true }));
app.use('/v1/auth', authRouter);
app.use('/v1/projects', projectRouter);
app.use('/v1', queueRouter, jobRouter, workerRouter);
app.use(errorHandler);
export { app };

if (process.env.NODE_ENV !== 'test') {
  const server = app.listen(Number(process.env.PORT ?? 3000), () => console.log(`API listening on ${process.env.PORT ?? 3000}`));
  process.on('SIGTERM', () => server.close(() => process.exit(0)));
  process.on('SIGINT', () => server.close(() => process.exit(0)));
}
