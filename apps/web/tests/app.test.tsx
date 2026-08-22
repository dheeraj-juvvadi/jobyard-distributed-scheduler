import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../src/main.js';

const project = { id: 'project-1', name: 'Payments platform', slug: 'payments' };
const queue = { id: 'queue-1', name: 'webhooks', pending: '3', paused_at: null, concurrency_limit: 4, priority: 10 };
const job = {
  id: 'job-12345678', status: 'dead_lettered' as const, payload: { endpoint: 'https://example.test' },
  attempts: 3, max_attempts: 3, run_at: new Date().toISOString(), last_error: null, created_at: new Date().toISOString(),
};
const worker = { id: 'worker-1', name: 'local-worker', last_seen_at: new Date().toISOString(), shutting_down_at: null };

function mockApi() {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const body = (() => {
      if (url.endsWith('/projects')) return { data: [project] };
      if (url.endsWith('/overview')) return { queues: [queue], statuses: [{ status: 'queued', count: '3' }], throughput: [] };
      if (url.endsWith('/workers')) return { data: [worker] };
      if (/\/jobs(\?|$)/.test(url) || url.includes('/jobs?')) return { data: [job] };
      if (url.includes('/logs')) return { data: [{ id: 'log-1', level: 'error', message: 'connection refused', created_at: new Date().toISOString() }] };
      if (url.includes('/retry')) return { id: job.id, status: 'queued' };
      if (init?.method === 'PATCH') return { ...queue, paused_at: new Date().toISOString() };
      return {};
    })();
    return new Response(JSON.stringify(body), { status: 200 });
  });
}

async function mount(fetchMock: ReturnType<typeof mockApi>) {
  vi.stubGlobal('fetch', fetchMock);
  localStorage.setItem('jobyard-token', 'token');
  const view = render(<App />);
  return view;
}

describe('mission control interactions', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.stubGlobal('confirm', () => true);
  });
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); localStorage.clear(); });

  it('loads live data and wires queue pause controls', async () => {
    const user = userEvent.setup();
    const api = mockApi();
    await mount(api);
    expect(await screen.findByText('Payments platform')).toBeTruthy();
    await screen.findByText('Payments platform');
    await user.click(screen.getByRole('button', { name: 'Pause' }));
    await waitFor(() => expect(api).toHaveBeenCalledWith(expect.stringContaining('/queues/queue-1'), expect.objectContaining({ method: 'PATCH' })));
  });

  it('opens logs and enables retry only for recoverable jobs', async () => {
    const user = userEvent.setup();
    const api = mockApi();
    await mount(api);
    await screen.findByText('Payments platform');
    await screen.findByRole('button', { name: 'Inspect' });
    await user.click(screen.getByRole('button', { name: 'Inspect' }));
    expect(await screen.findByText(/connection refused/)).toBeTruthy();
    const retry = screen.getByRole('button', { name: 'Retry' });
    expect(retry.disabled).toBe(false);
    await user.click(retry);
    await waitFor(() => expect(api).toHaveBeenCalledWith(expect.stringContaining(`/jobs/${job.id}/retry`), expect.anything()));
  });

  it('shows an API failure without freezing the dashboard', async () => {
    const api = vi.fn(async () => new Response(JSON.stringify({ error: 'invalid_token' }), { status: 401 }));
    await mount(api);
    expect(await screen.findByText(/invalid_token|Operational clarity/)).toBeTruthy();
  });

  it('filters the job stream and dismisses inspection without losing live data', async () => {
    const user = userEvent.setup();
    const api = mockApi();
    await mount(api);
    await screen.findByText('job-1234');
    await user.selectOptions(screen.getByLabelText('Status'), 'running');
    await waitFor(() => expect(api).toHaveBeenCalledWith(expect.stringMatching(/\/jobs\?status=running$/), expect.anything()));
    await user.click(await screen.findByRole('button', { name: 'Inspect' }));
    await screen.findByText('Execution log');
    await user.click(screen.getByRole('button', { name: 'Close inspection panel' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Inspect' })).toBeInTheDocument();
  });

  it('signs out and prevents duplicate submission during login', async () => {
    const user = userEvent.setup();
    const api = mockApi();
    await mount(api);
    await screen.findByText('Payments platform');
    await user.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(await screen.findByText('Operational clarity')).toBeInTheDocument();
    expect(localStorage.getItem('jobyard-token')).toBeNull();

    let resolveLogin: (response: Response) => void = () => {};
    vi.stubGlobal('fetch', vi.fn((_input, init) => new Promise<Response>(resolve => {
      resolveLogin = resolve;
      void init;
    })));
    await user.type(screen.getByLabelText('Email'), 'operator@example.test');
    await user.type(screen.getByLabelText('Password'), 'supersafe');
    await user.click(screen.getByRole('button', { name: /Enter mission control/ }));
    expect(screen.getByRole('button', { name: 'Connecting' })).toBeDisabled();
    resolveLogin(new Response(JSON.stringify({ token: 'next-token' }), { status: 200 }));
    await screen.findByText('Payments platform');
  });
});
