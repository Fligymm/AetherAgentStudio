import { ArrowRight, Bot, ChevronRight, Plus } from 'lucide-react';
import type { Navigate } from '../../app/routes';
import { Button, EmptyState, ErrorState, LoadingState, PageHeader, StatusBadge } from '../../components/ui';
import { useAgents } from './useAgents';
import { useAgentHistory } from './useAgentHistory';
import { useState } from 'react';
import type { AgentDefinition } from '../../../shared/agent-definition';
export function AgentsPage({ navigate }: { navigate: Navigate }) {
  const [query, setQuery] = useState('');
  const [afterId, setAfterId] = useState<string | undefined>();
  const [historyId, setHistoryId] = useState<string | undefined>();
  const [historyAfterVersion, setHistoryAfterVersion] = useState<number | undefined>();
  const [editing, setEditing] = useState<AgentDefinition | undefined>();
  const [saving, setSaving] = useState(false);
  const [writeError, setWriteError] = useState(false);
  const save = async () => {
    if (!editing || !window.aether) return;
    setSaving(true); setWriteError(false);
    const result = await window.aether.updateAgent({
      id: editing.id, expectedVersion: editing.version,
      draft: { name: editing.name, description: editing.description, systemPrompt: editing.systemPrompt,
        modelConfigId: editing.modelConfigId, toolIds: editing.toolIds, policyId: editing.policyId,
        executionConfig: editing.executionConfig, memoryConfig: editing.memoryConfig },
    });
    setSaving(false);
    if (result.ok) {
      setEditing(undefined);
      agents.retry();
    } else setWriteError(true);
  };
  const agents = useAgents({ limit: 20, ...(query ? { query } : {}), ...(afterId ? { afterId } : {}) });
  const history = useAgentHistory(historyId, historyAfterVersion);
  return <><PageHeader title="Agents" description="Define a purpose. Choose a model. Set clear boundaries."
    action={<Button icon={Plus} variant="primary" disabled aria-describedby="agent-note">Create agent</Button>} />
    <div className="agent-toolbar">
      <label htmlFor="agent-search">Search agents</label>
      <input id="agent-search" type="search" value={query} maxLength={100}
        placeholder="Name or description"
        onChange={(event) => { setQuery(event.target.value); setAfterId(undefined); }} />
    </div>
    <div className="list-heading"><h2>Agent library</h2>
      <StatusBadge tone={agents.status === 'ready' ? 'success' : 'neutral'}>
        {agents.status === 'ready' ? `${agents.page.items.length} loaded` : 'Read only'}
      </StatusBadge></div>
    {agents.status === 'loading' && <LoadingState />}
    {agents.status === 'error' && <ErrorState retry={agents.retry} />}
    {agents.status === 'unavailable' && <EmptyState icon={Bot} title="Desktop data unavailable"
      description="Agent data can only be loaded from the desktop application." />}
    {agents.status === 'ready' && agents.page.items.length === 0 && <EmptyState icon={Bot}
      title="Your agent library starts here" description="No agents are saved in this workspace.">
      <Button icon={ArrowRight} onClick={() => navigate('models')}>Explore Models</Button></EmptyState>}
    {agents.status === 'ready' && agents.page.items.length > 0 && <section className="agent-list" aria-label="Agent library">
      {agents.page.items.map((agent) => <article className="agent-row" key={agent.id}>
        <div><h3>{agent.name}</h3><p>{agent.description || 'No description'}</p>
          <span className="agent-meta">Version {agent.version} · Model {agent.modelConfigId}</span></div>
        <Button icon={ChevronRight} variant="ghost" onClick={() => {
          setHistoryId(historyId === agent.id ? undefined : agent.id);
          setHistoryAfterVersion(undefined);
        }} aria-expanded={historyId === agent.id}>
          {historyId === agent.id ? 'Hide history' : 'View history'}
        </Button></article>)}
    </section>}
    {historyId && <section className="agent-history" aria-label="Agent version history">
      <h2>Version history</h2>
      {history.status === 'loading' && <LoadingState />}
      {history.status === 'error' && <p role="alert">Version history is unavailable.</p>}
      {history.status === 'unavailable' && <p role="alert">Desktop data unavailable.</p>}
      {history.status === 'ready' && history.page.items.map((item) =>
        <article className="history-row" key={`${item.agentId}-${item.version}`}>
          <strong>Version {item.version}</strong><span>{item.definition.name}</span>
          <small>{item.definition.updatedAt}</small>
        </article>)}
      {history.status === 'ready' && history.page.nextAfterVersion && <div className="agent-pagination">
        <Button icon={ChevronRight} onClick={() => setHistoryAfterVersion(history.page.nextAfterVersion)}>
          Next history page
        </Button>
      </div>}
    </section>}
    {agents.status === 'ready' && agents.page.nextAfterId && <div className="agent-pagination">
      <Button icon={ChevronRight} onClick={() => setAfterId(agents.page.nextAfterId)}>Next page</Button>
    </div>}
    {agents.status === 'ready' && agents.page.items.length > 0 && <section className="settings-section" aria-label="Edit agent">
      <h2>Edit an agent</h2>
      <select aria-label="Agent to edit" value={editing?.id ?? ''} onChange={(event) => {
        setEditing(agents.page.items.find((agent) => agent.id === event.target.value));
        setWriteError(false);
      }}>
        <option value="">Choose an agent</option>
        {agents.page.items.map((agent) => <option key={agent.id} value={agent.id}>{agent.name}</option>)}
      </select>
      {editing && <><label htmlFor="edit-agent-name">Name</label>
        <input id="edit-agent-name" value={editing.name} maxLength={100}
          onChange={(event) => setEditing({ ...editing, name: event.target.value })} />
        <label htmlFor="edit-agent-description">Description</label>
        <textarea id="edit-agent-description" value={editing.description} maxLength={1000}
          onChange={(event) => setEditing({ ...editing, description: event.target.value })} />
        <Button icon={ChevronRight} onClick={() => void save()} disabled={saving || !editing.name.trim()}>
          {saving ? 'Saving' : 'Save changes'}
        </Button>
        <Button icon={ChevronRight} variant="ghost" disabled={saving} onClick={async () => {
          if (!window.aether || !window.confirm(`Delete ${editing.name}? This removes its saved history.`)) return;
          setSaving(true); setWriteError(false);
          const result = await window.aether.deleteAgent({ id: editing.id, expectedVersion: editing.version });
          setSaving(false);
          if (result.ok) { setEditing(undefined); agents.retry(); } else setWriteError(true);
        }}>Delete agent</Button>
        {writeError && <p role="alert">Agent changes could not be saved.</p>}
      </>}
    </section>}
    <p className="availability-note" id="agent-note">Creation, runtime execution, and other advanced capabilities remain unavailable.</p></>;
}
