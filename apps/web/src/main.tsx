import { FormEvent, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';

const api = import.meta.env.VITE_API_URL ?? 'http://localhost:3000/v1';
type Project = { id: string; name: string; slug: string };
type Overview = { queues: Array<{ id: string; name: string; pending: string; paused_at: string | null; concurrency_limit: number }>; statuses: Array<{ status: string; count: string }> };

function request(path: string, token: string, init?: RequestInit) {
  return fetch(`${api}${path}`, { ...init, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...init?.headers } }).then(async response => {
    const body = await response.json();
    if (!response.ok) throw new Error(body.error ?? 'Request failed');
    return body;
  });
}

function App() {
  const [token, setToken] = useState(localStorage.token ?? '');
  const [projects, setProjects] = useState<Project[]>([]);
  const [selected, setSelected] = useState<Project>();
  const [overview, setOverview] = useState<Overview>();
  const [message, setMessage] = useState('');

  useEffect(() => {
    if (!token) return;
    request('/projects', token).then(({ data }) => { setProjects(data); setSelected(data[0]); }).catch(error => setMessage(error.message));
  }, [token]);
  useEffect(() => {
    if (!selected) return;
    const load = () => request(`/projects/${selected.id}/overview`, token).then(setOverview).catch(error => setMessage(error.message));
    load(); const timer = setInterval(load, 10_000); return () => clearInterval(timer);
  }, [selected, token]);

  if (!token) return <Login onLogin={setToken} onError={setMessage} />;
  return <main>
    <header><div><strong>Jobyard</strong><span>Distributed work, without the noise</span></div><button onClick={() => { localStorage.removeItem('token'); setToken(''); }}>Sign out</button></header>
    {message && <p className="notice">{message}</p>}
    <section className="project-bar"><label>Project <select value={selected?.id} onChange={event => setSelected(projects.find(project => project.id === event.target.value))}>{projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}</select></label><span>Updates every 10 seconds</span></section>
    {!selected ? <Empty /> : <Dashboard overview={overview} />}
  </main>;
}

function Login({ onLogin, onError }: { onLogin(token: string): void; onError(message: string): void }) {
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); const form = new FormData(event.currentTarget);
    try { const data = await fetch(`${api}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: form.get('email'), password: form.get('password') }) }).then(r => r.json()); if (!data.token) throw new Error(data.error ?? 'Could not sign in'); localStorage.token = data.token; onLogin(data.token); } catch (error) { onError((error as Error).message); }
  }
  return <main className="login"><h1>Jobyard</h1><p>Keep background work visible and dependable.</p><form onSubmit={submit}><input name="email" type="email" placeholder="you@company.com" required /><input name="password" type="password" placeholder="Password" required /><button>Sign in</button></form><small>Register through <code>POST /v1/auth/register</code> for the first account.</small></main>;
}

function Dashboard({ overview }: { overview?: Overview }) {
  const total = overview?.statuses.reduce((sum, item) => sum + Number(item.count), 0) ?? 0;
  const failed = overview?.statuses.find(item => item.status === 'dead_lettered')?.count ?? '0';
  return <><section className="metrics"><Metric label="All jobs" value={total} /><Metric label="Queued" value={overview?.statuses.find(item => item.status === 'queued')?.count ?? '0'} /><Metric label="Needs attention" value={failed} tone="warning" /></section><section className="panel"><div className="panel-heading"><h2>Queues</h2><span>{overview ? 'Live' : 'Loading…'}</span></div><table><thead><tr><th>Queue</th><th>Pending</th><th>Concurrency</th><th>State</th></tr></thead><tbody>{overview?.queues.map(queue => <tr key={queue.id}><td>{queue.name}</td><td>{queue.pending}</td><td>{queue.concurrency_limit}</td><td><span className={queue.paused_at ? 'tag paused' : 'tag'}>{queue.paused_at ? 'Paused' : 'Active'}</span></td></tr>)}</tbody></table>{overview?.queues.length === 0 && <Empty />}</section></>;
}
function Metric({ label, value, tone = '' }: { label: string; value: string | number; tone?: string }) { return <article className={`metric ${tone}`}><span>{label}</span><strong>{value}</strong></article>; }
function Empty() { return <p className="empty">Nothing here yet. Create a project and a queue through the API to start processing work.</p>; }
createRoot(document.getElementById('root')!).render(<App />);
