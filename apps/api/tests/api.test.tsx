import request from 'supertest';
import jwt from 'jsonwebtoken';
import { beforeEach, describe, expect, it, vi } from 'vitest';

process.env.DATABASE_URL ||= 'postgres://test';
process.env.JWT_SECRET ||= 'integration-test-secret-value';

const query = vi.fn();
const connect = vi.fn(async () => ({
  query,
  release() {},
}));

vi.mock('../src/lib/db.js', () => ({
  pool: { query, connect },
  transaction: async (work: (client: unknown) => Promise<unknown>) => work({ query }),
}));

async function app() {
  const { app: expressApp } = await import('../src/server.js');
  return expressApp;
}

function auth() {
  return `Bearer ${jwt.sign({ sub: '11111111-1111-4111-8111-111111111111' }, process.env.JWT_SECRET!)}`;
}

function rows(value: unknown) {
  return { rows: Array.isArray(value) ? value : [value], rowCount: Array.isArray(value) ? value.length : 1 };
}

beforeEach(() => {
  query.mockReset();
  connect.mockClear();
});

describe('control plane edge cases', () => {
  it('rejects malformed status filters without touching the database', async () => {
    const response = await request(await app()).get('/v1/jobs').set('authorization', auth()).query({ status: 'not-a-status' });
    expect(response.status).toBe(400);
    expect(response.body.error).toBe('invalid_request');
    expect(query).not.toHaveBeenCalled();
  });

  it('clamps pagination to safe bounds', async () => {
    query.mockResolvedValueOnce(rows([{ id: 'project-1' }]));
    const response = await request(await app()).get('/v1/jobs').set('authorization', auth()).query({ page: '0', limit: '1000' });
    expect(response.status).toBe(400);
  });

  it('returns an existing idempotent job instead of inserting a duplicate', async () => {
    query.mockResolvedValueOnce(rows([{ id: 'queue-1' }]));
    query.mockImplementationOnce(async () => { throw Object.assign(new Error('duplicate'), { code: '23505' }); });
    query.mockResolvedValueOnce(rows({ id: 'job-1' }));
    const response = await request(await app())
      .post('/v1/queues/queue-1/jobs')
      .set('authorization', auth())
      .send({ payload: {}, idempotencyKey: 'same-key' });
    expect(response.status).toBe(200);
    expect(response.body.duplicate).toBe(true);
  });

  it('maps duplicate users, projects, and queues to conflict responses', async () => {
    query.mockRejectedValueOnce(Object.assign(new Error('duplicate'), { code: '23505' }));
    const user = await request(await app()).post('/v1/auth/register').send({
      email: 'owner@example.test', password: 'supersecret', name: 'Operations',
    });
    expect(user.status).toBe(409);
    expect(user.body.error).toBe('email_already_exists');

    query.mockResolvedValueOnce(rows([{ organization_id: '22222222-2222-4222-8222-222222222222' }]));
    query.mockResolvedValueOnce(rows({ id: 'project-1', slug: 'payments' }));
    const project = await request(await app()).post('/v1/projects').set('authorization', auth()).send({
      organizationId: '22222222-2222-4222-8222-222222222222', name: 'Payments', slug: 'payments',
    });
    expect(project.status).toBe(201);
    query.mockResolvedValueOnce(rows([{ organization_id: '22222222-2222-4222-8222-222222222222' }]));
    query.mockRejectedValueOnce(Object.assign(new Error('duplicate'), { code: '23505' }));
    const duplicateProject = await request(await app()).post('/v1/projects').set('authorization', auth()).send({
      organizationId: '22222222-2222-4222-8222-222222222222', name: 'Payments', slug: 'payments',
    });
    expect(duplicateProject.status).toBe(409);
    expect(duplicateProject.body.error).toBe('project_slug_already_exists');

    query.mockResolvedValueOnce(rows([{ id: 'project-1' }]));
    query.mockRejectedValueOnce(Object.assign(new Error('duplicate'), { code: '23505' }));
    const queue = await request(await app()).post('/v1/projects/33333333-3333-4333-8333-333333333333/queues')
      .set('authorization', auth()).send({ name: 'webhooks' });
    expect(queue.status).toBe(409);
    expect(queue.body.error).toBe('queue_name_already_exists');
  });

  it('rejects retry policies owned by a different project', async () => {
    query.mockResolvedValueOnce(rows([{ id: 'project-1' }]));
    query.mockResolvedValueOnce({ rows: [], rowCount: 0 });
    const response = await request(await app()).post('/v1/projects/project-1/queues').set('authorization', auth())
      .send({ name: 'isolated', retryPolicyId: '44444444-4444-4444-8444-444444444444' });
    expect(query.mock.calls.at(-2)?.[0]).toContain('organization_members');
    expect(query.mock.calls.at(-1)?.[0]).toContain('retry_policies');
    expect(response.status).toBe(409);
    expect(response.body.error).toBe('retry_policy_not_in_project');
  });

  it('returns a conflict when a recoverable job changes during retry', async () => {
    const jobId = '55555555-5555-4555-8555-555555555555';
    query.mockResolvedValueOnce(rows([{ id: jobId, status: 'failed' }]));
    query.mockResolvedValueOnce({ rowCount: 0 });
    const response = await request(await app()).post(`/v1/jobs/${jobId}/retry`).set('authorization', auth());
    expect(response.status).toBe(409);
    expect(response.body.error).toBe('job_state_changed');
  });

  it('blocks unauthorized cross-origin browser requests', async () => {
    const response = await request(await app()).get('/health').set('origin', 'https://untrusted.example');
    expect(response.status).toBe(403);
    expect(response.body.error).toBe('origin_not_allowed');
  });
});
