import { useEffect, useState } from 'react';
import { ArrowRight, History } from 'lucide-react';
import type { Navigate } from '../../app/routes';
import { Button, EmptyState, PageHeader, StatusBadge } from '../../components/ui';
import type { AgentRun, RunDetail } from '../../../shared/run';

function statusTone(status: AgentRun['status']): 'success' | 'warning' | 'danger' | 'neutral' {
  if (status === 'succeeded') return 'success';
  if (status === 'failed' || status === 'timed_out') return 'danger';
  if (status === 'running' || status === 'awaiting_approval') return 'warning';
  return 'neutral';
}

function when(value: string | null): string {
  return value === null ? '—' : new Date(value).toLocaleString();
}

export function RunsPage({ navigate }: { navigate: Navigate }) {
  const [runs, setRuns] = useState<readonly AgentRun[]>([]);
  const [unavailable, setUnavailable] = useState(false);
  const [selected, setSelected] = useState<RunDetail | null>(null);
  const [detailError, setDetailError] = useState(false);

  useEffect(() => {
    let active = true;
    const api = window.aether;
    if (!api || typeof api.listRuns !== 'function') {
      queueMicrotask(() => { if (active) setUnavailable(true); });
      return () => { active = false; };
    }
    void api.listRuns({ limit: 20 }).then((result) => {
      if (!active) return;
      if (result.ok) setRuns(result.data.items);
      else setUnavailable(true);
    }).catch(() => { if (active) setUnavailable(true); });
    return () => { active = false; };
  }, []);

  const openRun = async (id: string) => {
    const api = window.aether;
    if (!api || typeof api.getRun !== 'function') return;
    setDetailError(false);
    const result = await api.getRun(id);
    if (result.ok) setSelected(result.data);
    else setDetailError(true);
  };

  return <>
    <PageHeader title="Runs" description="A record of execution, decisions and results." />
    {runs.length === 0
      ? <EmptyState icon={History} title="No run records loaded"
        description={unavailable
          ? 'Run history is unavailable. No in-memory execution history is fabricated.'
          : 'No run records are stored yet. Runtime execution is not connected to this page.'}>
        <Button icon={ArrowRight} onClick={() => navigate('agents')}>Explore Agents</Button>
      </EmptyState>
      : <section aria-label="Run history" className="tool-catalog">
        <p className="availability-note">Read-only run metadata. Prompt and model response text are not stored.</p>
        <ul>
          {runs.map((run) => <li key={run.id}>
            <div><strong>{run.agentId}</strong> <code>{run.id}</code></div>
            <p>Version {run.agentVersion} · {when(run.createdAt)} · {run.turnCount} turn(s)</p>
            <dl>
              <div><dt>Status</dt><dd><StatusBadge tone={statusTone(run.status)}>{run.status}</StatusBadge></dd></div>
              <div><dt>Stop</dt><dd>{run.stopReason ?? '—'}</dd></div>
            </dl>
            <Button onClick={() => void openRun(run.id)}>View details</Button>
          </li>)}
        </ul>
      </section>}
    {detailError && <p role="alert" className="availability-note">Run details are unavailable.</p>}
    {selected && <section aria-label="Run details" className="card-grid">
      <h2 className="section-heading">Run {selected.run.id}</h2>
      <p className="availability-note">Status: {selected.run.status}; created {when(selected.run.createdAt)}.</p>
      <ol>
        {selected.events.map((event) => <li key={event.id}>
          <code>{event.sequence}</code> {event.type} {event.summary ?? ''}
        </li>)}
      </ol>
    </section>}
  </>;
}