import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import './styles.css';

export const api = import.meta.env.VITE_API_URL ?? 'http://localhost:3000/v1';

type LogRow = { id: string; level: string; message: string; created_at: string };
type Project = { id: string; name: string; slug: string };
type Queue = { id: string; name: string; pending: string; paused_at: string | null; concurrency_limit: number; priority: number };
type Overview = { queues: Queue[]; statuses: Array<{ status: JobStatus; count: string }>; throughput: Array<{ hour: string; count: string }> };
type WorkerRow = { id: string; name: string; last_seen_at: string; shutting_down_at: string | null; active_jobs?: number };
type Job = { id: string; status: JobStatus; payload: Record<string, unknown>; attempts: number; max_attempts: number; run_at: string; last_error: string | null; created_at: string };
type JobStatus = 'queued' | 'scheduled' | 'claimed' | 'running' | 'completed' | 'failed' | 'dead_lettered';
type Toast = { tone: 'success' | 'error'; message: string };

class ApiError extends Error {
  constructor(message: string, readonly code: string) {
    super(message);
  }
}

async function request(path: string, token: string, init?: RequestInit) {
  let response: Response;
  try {
    response = await fetch(`${api}${path}`, {
      ...init,
      headers: { authorization: `Bearer ${token}`, ...(init?.body ? { 'content-type': 'application/json' } : {}), ...init?.headers },
    });
  } catch {
    throw new ApiError('The control plane is unreachable', 'network_error');
  }
  const text = await response.text();
  const body = text ? JSON.parse(text) : {};
  if (!response.ok) throw new ApiError(body.error ?? `Request failed with ${response.status}`, body.error ?? 'request_failed');
  return body;
}

function formatCount(value: string | number | undefined) {
  return Number(value ?? 0).toLocaleString();
}

function relativeTime(value?: string | null) {
  if (!value) return 'unknown';
  const seconds = Math.max(0, Math.round((Date.now() - new Date(value).getTime()) / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  return `${Math.floor(seconds / 3600)}h ago`;
}

function App() {
  const [token, setToken] = useState(() => localStorage.getItem('jobyard-token') ?? '');
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectId, setProjectId] = useState('');
  const [overview, setOverview] = useState<Overview>();
  const [workers, setWorkers] = useState<WorkerRow[]>([]);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [selectedQueue, setSelectedQueue] = useState('all');
  const [selectedJob, setSelectedJob] = useState<Job>();
  const [logs, setLogs] = useState<LogRow[]>([]);
  const [statusFilter, setStatusFilter] = useState<JobStatus | 'all'>('all');
  const [toast, setToast] = useState<Toast>();
  const [refreshedAt, setRefreshedAt] = useState<Date>();
  const [busy, setBusy] = useState<string[]>([]);
  const tokenRef = useRef(token);
  tokenRef.current = token;
  const selected = useMemo(() => projects.find(project => project.id === projectId), [projectId, projects]);
  const markBusy = (key: string, value: boolean) => setBusy(current => value ? [...current, key] : current.filter(item => item !== key));

  const report = useCallback((tone: Toast['tone'], message: string) => {
    setToast({ tone, message });
    window.setTimeout(() => setToast(undefined), 5000);
  }, []);

  useEffect(() => {
    if (!token) {
      localStorage.removeItem('jobyard-token');
      return;
    }
    localStorage.setItem('jobyard-token', token);
    request('/projects', token)
      .then(({ data }: { data: Project[] }) => {
        setProjects(data);
        setProjectId(current => current || data[0]?.id || '');
        report('success', data.length ? 'Connected to the control plane' : 'Signed in. Create a project through the API.');
      })
      .catch(error => {
        if ((error as ApiError).code === 'invalid_token') setToken('');
        report('error', error.message);
      });
  }, [report, token]);

  const loadOverview = useCallback(async () => {
    if (!selected || !tokenRef.current) return;
    try {
      const [nextOverview, nextWorkers] = await Promise.all([
        request(`/projects/${selected.id}/overview`, tokenRef.current),
        request(`/projects/${selected.id}/workers`, tokenRef.current),
      ]);
      setOverview(nextOverview as Overview);
      setWorkers((nextWorkers as { data: WorkerRow[] }).data);
      const overviewData = nextOverview as Overview;
      const nextQueueId = overviewData.queues.some((queue: Queue) => queue.id === selectedQueue) ? selectedQueue : 'all';
      const jobsPath = nextQueueId === 'all'
        ? `/jobs${statusFilter === 'all' ? '' : `?status=${statusFilter}`}`
        : `/queues/${nextQueueId}/jobs${statusFilter === 'all' ? '' : `?status=${statusFilter}`}`;
      const nextJobs = await request(jobsPath, tokenRef.current);
      const nextRows = (nextJobs as { data?: Job[] }).data ?? [];
      setJobs(nextRows);
      setSelectedJob(current => nextRows.find(job => job.id === current?.id));
      setRefreshedAt(new Date());
    } catch (error) {
      report('error', (error as Error).message);
    }
  }, [report, selected, selectedQueue, statusFilter]);

  useEffect(() => {
    void loadOverview();
    const timer = setInterval(() => void loadOverview(), 10_000);
    return () => clearInterval(timer);
  }, [loadOverview]);

  async function mutate(key: string, action: () => Promise<unknown>, successMessage: string) {
    markBusy(key, true);
    try {
      await action();
      report('success', successMessage);
      await loadOverview();
    } catch (error) {
      report('error', (error as Error).message);
    } finally {
      markBusy(key, false);
    }
  }

  function patchQueue(queueId: string, paused: boolean) {
    return mutate(`queue-${queueId}`, () => request(`/queues/${queueId}`, tokenRef.current, { method: 'PATCH', body: JSON.stringify({ paused }) }), paused ? 'Queue paused' : 'Queue resumed');
  }

  function retryJob(jobId: string) {
    return mutate(`job-${jobId}`, () => request(`/jobs/${jobId}/retry`, tokenRef.current, { method: 'POST' }), 'Retry accepted');
  }

  async function openLogs(job: Job) {
    setSelectedJob(job);
    try {
      const response = await request(`/jobs/${job.id}/logs`, tokenRef.current);
      setLogs((response as { data: LogRow[] }).data);
    } catch (error) {
      report('error', (error as Error).message);
      setLogs([]);
    }
  }

  if (!token) return <Login onLogin={setToken} />;

  return (
    <div className="shell">
      <div className="grid-field" aria-hidden="true" />
      <main>
        <header>
          <a className="brand" href="#queues"><span className="brand-mark">JY</span><span><strong>Jobyard</strong><small>Mission Control</small></span></a>
          <button type="button" onClick={() => setToken('')}>Sign out</button>
        </header>
        <section className="project-bar">
          <label>Project
            <select value={projectId} onChange={event => { setProjectId(event.target.value); setSelectedQueue('all'); }} disabled={!projects.length}>
              {projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
              {!projects.length && <option value="">No projects</option>}
            </select>
          </label>
          <p><span aria-hidden className={`pulse ${workers.some(worker => !worker.shutting_down_at && Date.now() - new Date(worker.last_seen_at).getTime() < 90_000) ? 'live' : 'idle'}`} /><span>{workers.some(worker => !worker.shutting_down_at) ? 'Workers online' : 'No live workers'} · updated {refreshedAt ? relativeTime(refreshedAt.toISOString()) : 'never'}</span></p>
        </section>
        {toast && <output className={`notice ${toast.tone}`} role="status">{toast.message}</output>}
        {!selected ? <Empty title="No project selected" body="Create your first project through the API to activate this dashboard." /> : (
          <>
            <section className="metrics">
              <Metric label="Total jobs" value={formatCount(overview?.statuses.reduce((sum, item) => sum + Number(item.count), 0))} hint={`${overview?.queues.length ?? 0} queues`} />
              <Metric label="Runnable now" value={formatCount(overview?.statuses.filter(item => ['queued', 'scheduled'].includes(item.status)).reduce((sum, item) => sum + Number(item.count), 0))} hint="Queued and scheduled" />
              <Metric label="In flight" value={formatCount(overview?.statuses.filter(item => ['claimed', 'running'].includes(item.status)).reduce((sum, item) => sum + Number(item.count), 0))} hint="Claimed or running" />
              <Metric label="Needs attention" value={formatCount(overview?.statuses.find(item => ['failed', 'dead_lettered'].includes(item.status))?.count)} hint="Failed or DLQ" tone="warning" />
            </section>

            <section className="panel" id="queues">
              <div className="panel-heading"><h2>Queue control</h2><span>{overview ? 'Live' : 'Loading'}</span></div>
              <table><thead><tr><th>Queue</th><th>Priority</th><th>Pending</th><th>Concurrency</th><th>State</th><th>Action</th></tr></thead>
                <tbody>
                  {overview?.queues.map(queue => (
                    <tr key={queue.id}>
                      <td>{queue.name}</td><td>{queue.priority}</td><td>{formatCount(queue.pending)}</td><td>{queue.concurrency_limit}</td>
                      <td><span className={`tag ${queue.paused_at ? 'paused' : ''}`}>{queue.paused_at ? 'Paused' : 'Active'}</span></td>
                      <td><button type="button" disabled={busy.includes(`queue-${queue.id}`)} onClick={() => void patchQueue(queue.id, !queue.paused_at)}>{queue.paused_at ? 'Resume' : 'Pause'}</button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {overview && overview.queues.length === 0 && <Empty title="No queues yet" body="POST /v1/projects/:id/queues to add one." />}
            </section>

            <section className="panel" id="jobs">
              <div className="panel-heading"><h2>Job stream</h2>
                <label className="inline-label">Queue
                  <select value={selectedQueue} onChange={event => setSelectedQueue(event.target.value)}>
                    <option value="all">All monitored</option>
                    {overview?.queues.map(queue => <option key={queue.id} value={queue.id}>{queue.name}</option>)}
                  </select>
                </label>
                <label className="inline-label">Status
                  <select value={statusFilter} onChange={event => setStatusFilter(event.target.value as JobStatus | 'all')}>
                    {(['all', 'queued', 'scheduled', 'running', 'dead_lettered'] as const).map(status => <option key={status} value={status}>{status.replace('_', ' ')}</option>)}
                  </select>
                </label>
                <button type="button" className="secondary" onClick={() => void loadOverview()} disabled={busy.includes('refresh')}>Refresh</button>
              </div>
              {jobs.length ? <ul className="job-list">{jobs.map(job => (
                <li key={job.id}>
                  <div><code>{job.id.slice(0, 8)}</code><span className={`tag ${job.status}`}>{job.status.replace('_', ' ')}</span></div>
                  <p>{JSON.stringify(job.payload)}</p>
                  <small>Attempt {job.attempts}/{job.max_attempts} · {relativeTime(job.created_at)}</small>
                  <div className="actions"><button type="button" onClick={() => void openLogs(job)}>Inspect</button><button type="button" disabled={!['failed', 'dead_lettered'].includes(job.status) || busy.includes(`job-${job.id}`)} onClick={() => void retryJob(job.id)}>Retry</button></div>
                </li>
              ))}</ul> : <Empty title="No matching jobs" body="Change filters, enqueue work, or wait for the next poll." />}
            </section>

            <section className="panel" id="workers"><div className="panel-heading"><h2>Worker fleet</h2><span>{workers.length} registered</span></div>
              {workers.length ? workers.map(worker => (
                <article key={worker.id} className="worker-row"><div><strong>{worker.name}</strong><small>{relativeTime(worker.last_seen_at)}</small></div><span className={`tag ${worker.shutting_down_at ? 'paused' : 'healthy'}`}>{worker.shutting_down_at ? 'Draining' : 'Healthy'}</span></article>
              )) : <Empty title="No workers visible" body="Start npm run dev:worker and keep its heartbeat alive." />}
            </section>
          </>
        )}

        {selectedJob && (
          <dialog open className="drawer" aria-labelledby="inspection-title">
            <article><header><h3 id="inspection-title">Execution log</h3><button type="button" className="close" aria-label="Close inspection panel" onClick={() => { setSelectedJob(undefined); setLogs([]); }}>×</button></header>
              {logs.length ? logs.map(log => <p key={log.id}><b>{log.level.toUpperCase()}</b> {log.message}<time>{relativeTime(log.created_at)}</time></p>) : <Empty title="No logs loaded" body="This job may not have reached a worker." />}
            </article>
          </dialog>
        )}
      </main>
    </div>
  );
}

function Login({ onLogin }: { onLogin(token: string): void }) {
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    setSubmitting(true);
    setError('');
    try {
      const response = await fetch(`${api}/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(Object.fromEntries(data)),
      });
      const body = await response.json();
      if (!response.ok || !body.token) throw new Error(body.error ?? 'Could not sign in');
      onLogin(body.token);
    } catch (caught) {
      setError((caught as Error).message);
    } finally {
      setSubmitting(false);
    }
  }
  return <main className="login"><div className="login-frame"><span className="brand-mark">JY</span><h1>Operational clarity</h1><p>Observe queues, recover failures, and command distributed work.</p>
    <form onSubmit={submit}><label>Email<input name="email" type="email" autoComplete="email" required /></label><label>Password<input name="password" type="password" autoComplete="current-password" minLength={8} required /></label><button disabled={submitting}>{submitting ? 'Connecting' : 'Enter mission control'}</button></form>
    {error && <output className="notice error" role="alert">{error}</output>}
    <small>Create the first account through POST /v1/auth/register.</small></div></main>;
}

function Metric({ label, value, hint, tone }: { label: string; value: string; hint: string; tone?: string }) {
  return <article className={`metric ${tone ?? ''}`}><span>{label}</span><strong>{value}</strong><small>{hint}</small></article>;
}

function Empty({ title, body }: { title: string; body: string }) {
  return <div className="empty"><strong>{title}</strong><p>{body}</p></div>;
}

export default App;
