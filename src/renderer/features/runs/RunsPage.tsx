import { useEffect, useState } from 'react';
import { ArrowRight, History, Play } from 'lucide-react';
import type { Navigate } from '../../app/routes';
import { Button, EmptyState, PageHeader, StatusBadge } from '../../components/ui';
import type { AgentRun, RunDetail } from '../../../shared/run';
import type { AgentDefinition } from '../../../shared/agent-definition';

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
  const [agents, setAgents] = useState<readonly AgentDefinition[]>([]);
  const [agentId, setAgentId] = useState('');
  const [prompt, setPrompt] = useState('');
  const [toolChoice, setToolChoice] = useState<'' | 'auto' | 'none' | 'required'>('');
  const [starting, setStarting] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const [error, setError] = useState(false);
  const [selected, setSelected] = useState<RunDetail | null>(null);
  const [outputText, setOutputText] = useState<string | null>(null);
  const [detailError, setDetailError] = useState(false);

  const loadRuns = async () => {
    const api = window.aether;
    if (!api || typeof api.listRuns !== 'function') {
      setUnavailable(true);
      return;
    }
    const result = await api.listRuns({ limit: 20 });
    if (result.ok) { setRuns(result.data.items); setUnavailable(false); }
    else { setUnavailable(true); setRuns([]); }
  };

  useEffect(() => {
    let active = true;
    const api = window.aether;
    if (!api) {
      queueMicrotask(() => { if (active) setUnavailable(true); });
      return () => { active = false; };
    }
    if (typeof api.listRuns === 'function') {
      void api.listRuns({ limit: 20 }).then((result) => {
        if (!active) return;
        if (result.ok) { setRuns(result.data.items); setUnavailable(false); }
        else { setUnavailable(true); setRuns([]); }
      }).catch(() => { if (active) setUnavailable(true); });
    } else queueMicrotask(() => { if (active) setUnavailable(true); });
    if (typeof api.listAgents === 'function') {
      void api.listAgents({ limit: 20 }).then((result) => {
        if (active && result.ok) setAgents(result.data.items);
      }).catch(() => undefined);
    }
    return () => { active = false; };
  }, []);

  const openRun = async (id: string) => {
    const api = window.aether;
    if (!api || typeof api.getRun !== 'function') return;
    setDetailError(false);
    const result = await api.getRun(id);
    if (result.ok) { setSelected(result.data); setOutputText(null); }
    else setDetailError(true);
  };

  const startRun = async () => {
    const api = window.aether;
    if (!api || typeof api.startRun !== 'function' || !agentId || prompt.trim().length === 0) return;
    setStarting(true);
    setError(false);
    try {
      const result = await api.startRun({ agentId, prompt,
        ...(toolChoice === '' ? {} : { toolChoice }) });
      if (!result.ok) { setError(true); return; }
      setSelected({ run: result.data.run, events: result.data.events });
      setOutputText(result.data.outputText);
      await loadRuns();
    } catch { setError(true); } finally { setStarting(false); }
  };

  return <>
    <PageHeader title="Runs" description="A record of execution, decisions and results." />
    {agents.length > 0 && <section aria-label="Start a run" className="tool-catalog">
      <h2 className="section-heading">Start a run</h2>
      <label htmlFor="run-agent">Agent</label>
      <select id="run-agent" value={agentId} onChange={(event) => setAgentId(event.target.value)}>
        <option value="">Select an agent</option>
        {agents.map((agent) => <option key={agent.id} value={agent.id}>{agent.name} (v{agent.version})</option>)}
      </select>
      <label htmlFor="run-tool-choice">Tool choice</label>
      <select id="run-tool-choice" value={toolChoice}
        onChange={(event) => setToolChoice(event.target.value as typeof toolChoice)}>
        <option value="">Provider default</option>
        <option value="auto">Auto</option>
        <option value="none">None</option>
        <option value="required">Required</option>
      </select>
      <label htmlFor="run-prompt">Prompt</label>
      <textarea id="run-prompt" maxLength={2048} value={prompt}
        onChange={(event) => setPrompt(event.target.value)} />
      <Button icon={Play} disabled={starting || !agentId || prompt.trim().length === 0}
        onClick={() => void startRun()}>{starting ? 'Running…' : 'Start run'}</Button>
      <p className="availability-note">One model turn only. Prompt and response text are not persisted in the Run record; response text is shown for this session.</p>
    </section>}
    {error && <p role="alert" className="availability-note">The run did not start or complete.</p>}
    {runs.length === 0
      ? <EmptyState icon={History} title="No run records loaded"
        description={unavailable
          ? 'Run history is unavailable. No in-memory execution history is fabricated.'
          : 'No run records are stored yet. Select an agent above to start one.'}>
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
      {outputText && <div><h3 className="section-heading">Output</h3><pre>{outputText}</pre></div>}
      <ol>
        {selected.events.map((event) => <li key={event.id}>
          <code>{event.sequence}</code> {event.type} {event.summary ?? ''}
        </li>)}
      </ol>
    </section>}
  </>;
}