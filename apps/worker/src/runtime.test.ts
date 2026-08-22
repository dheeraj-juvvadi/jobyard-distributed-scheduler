import { describe, expect, it, vi } from 'vitest';
import { createJobRunner, retryDelaySeconds, runPayload, type ClaimedJob } from '../src/runtime.js';

function makeJob(overrides: Partial<ClaimedJob> = {}): ClaimedJob {
  return {
    id: 'job-1', queue_id: 'queue-1', payload: {}, attempts: 1, max_attempts: 3,
    claimed_by_worker_id: 'worker-1',
    strategy: 'exponential', base_delay_seconds: 2, max_delay_seconds: 10,
    ...overrides,
  };
}

type Query = { match: RegExp | string; response: { rows?: unknown[]; rowCount?: number | null } };

function makeDatabase(queries: Query[]) {
  const calls: Array<{ sql: string; values?: unknown[] }> = [];
  const client = {
    query: vi.fn(async (sql: string, values?: unknown[]) => {
      calls.push({ sql, values });
      const match = queries.find(query =>
        typeof query.match === 'string' ? query.match === sql : query.match.test(sql),
      );
      return match ? match.response : { rows: [], rowCount: 0 };
    }),
    release: vi.fn(),
  };
  return { db: { connect: async () => client }, client, calls };
}

const claimSql = /with selected as \(/;
const completeSql = /status='completed'/;
const deadSql = /status='dead_lettered'/;
const retrySql = /status='scheduled'.*last_error/s;
const reclaimSql = /update jobs j set status='queued'/;

describe('retry semantics', () => {
  it('applies exponential backoff and caps the delay', () => {
    expect(retryDelaySeconds(makeJob())).toBe(2);
    expect(retryDelaySeconds(makeJob({ attempts: 4 }))).toBe(10);
  });

  it('uses linear and fixed strategies', () => {
    expect(retryDelaySeconds(makeJob({ attempts: 3, strategy: 'linear' }))).toBe(6);
    expect(retryDelaySeconds(makeJob({ attempts: 9, strategy: 'fixed' }))).toBe(2);
  });

  it('rejects invalid policies instead of producing unsafe delays', () => {
    expect(() => retryDelaySeconds(makeJob({ attempts: 0 }))).toThrow(RangeError);
  });
});

describe('worker lifecycle', () => {
  it('claims one due job and records its execution atomically', async () => {
    const claimed = makeJob();
    const database = makeDatabase([{ match: claimSql, response: { rows: [claimed], rowCount: 1 } }]);
    const runner = createJobRunner(database.db as any);
    await expect(runner.claimNextJob('worker-1')).resolves.toEqual(claimed);
    expect(database.calls[1].values).toEqual(['worker-1']);
    expect(database.calls.some(call => call.sql.startsWith('insert into job_executions'))).toBe(true);
    expect(database.calls.at(-1)?.sql).toBe('commit');
  });

  it('commits an empty claim without creating execution records', async () => {
    const database = makeDatabase([]);
    const runner = createJobRunner(database.db as any);
    await expect(runner.claimNextJob('worker-1')).resolves.toBeUndefined();
    expect(database.calls.some(call => call.sql.startsWith('insert into job_executions'))).toBe(false);
  });

  it('only completes a job that remains owned by the worker', async () => {
    const database = makeDatabase([{ match: completeSql, response: { rowCount: 0 } }]);
    const runner = createJobRunner(database.db as any);
    await expect(runner.finish(makeJob({ claimed_by_worker_id: 'stale-worker' }))).rejects.toThrow('job_no_longer_owned');
    expect(database.client.query).toHaveBeenCalledWith('rollback');
  });

  it('rejects lifecycle mutations for jobs without worker ownership', async () => {
    const runner = createJobRunner({ connect: async () => { throw new Error('database must not be touched'); } } as any);
    await expect(runner.finish(makeJob({ claimed_by_worker_id: null }))).rejects.toThrow('job_not_owned_by_worker');
    await expect(runner.fail(makeJob({ claimed_by_worker_id: null }), new Error('failure'))).rejects.toThrow('job_not_owned_by_worker');
  });

  it('moves exhausted jobs to the DLQ with upsert recovery', async () => {
    const database = makeDatabase([{ match: deadSql, response: { rowCount: 1 } }]);
    const runner = createJobRunner(database.db as any);
    await runner.fail(makeJob({ max_attempts: 1 }), new Error('network down'));
    expect(database.calls.some(call => call.sql.includes('dead_letter_queue_entries'))).toBe(true);
    expect(database.calls.at(-1)?.sql).toBe('commit');
  });

  it('requeues non-exhausted failures with capped delay', async () => {
    const database = makeDatabase([{ match: retrySql, response: { rowCount: 1 } }]);
    const runner = createJobRunner(database.db as any);
    await runner.fail(makeJob(), new Error('transient'));
    expect(database.calls.find(call => retrySql.test(call.sql))?.values?.[1]).toBe(2);
  });

  it('marks executions failed when reclaiming abandoned work', async () => {
    const database = makeDatabase([{ match: reclaimSql, response: { rows: [{ id: 'job-1' }], rowCount: 1 } }]);
    const runner = createJobRunner(database.db as any);
    await expect(runner.reclaimAbandonedJobs()).resolves.toBe(1);
    expect(database.calls.some(call => call.sql.includes("set status='failed'"))).toBe(true);
  });
});

describe('payload execution', () => {
  it('blocks unsupported protocols and disallowed hosts', async () => {
    const fetchImpl = vi.fn();
    await expect(runPayload(makeJob({ payload: { endpoint: 'file:///etc/passwd' } }), undefined, fetchImpl as any)).rejects.toThrow('HTTP or HTTPS');
    await expect(runPayload(makeJob({ payload: { endpoint: 'https://insecure.test' } }), ['allowed.test'], fetchImpl as any)).rejects.toThrow('not allowed');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('posts JSON only after validation and rejects failed responses', async () => {
    const fetchImpl = vi.fn().mockResolvedValueOnce(new Response(null, { status: 204 })).mockResolvedValueOnce(new Response('', { status: 500 }));
    const payload = { endpoint: 'https://allowed.test/hook', body: { id: 7 } };
    await runPayload(makeJob({ payload }), ['allowed.test'], fetchImpl as any);
    expect(fetchImpl).toHaveBeenNthCalledWith(1, new URL(payload.endpoint), expect.objectContaining({ method: 'POST' }));
    await expect(runPayload(makeJob({ payload }), ['allowed.test'], fetchImpl as any)).rejects.toThrow('Webhook returned 500');
  });

  it('rejects invalid webhook timeouts before making a request', async () => {
    const previousTimeout = process.env.WEBHOOK_TIMEOUT_MS;
    const fetchImpl = vi.fn();
    process.env.WEBHOOK_TIMEOUT_MS = '0';
    await expect(runPayload(makeJob({ payload: { endpoint: 'https://allowed.test' } }), ['allowed.test'], fetchImpl as any))
      .rejects.toThrow('Webhook timeout must be positive');
    expect(fetchImpl).not.toHaveBeenCalled();
    if (previousTimeout === undefined) delete process.env.WEBHOOK_TIMEOUT_MS;
    else process.env.WEBHOOK_TIMEOUT_MS = previousTimeout;
  });
});
