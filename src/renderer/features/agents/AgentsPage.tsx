import { ArrowRight, Bot, ChevronRight, Download, Plus, Sparkles, Upload } from 'lucide-react';
import type { Navigate } from '../../app/routes';
import { Button, EmptyState, ErrorState, LoadingState, PageHeader, StatusBadge } from '../../components/ui';
import { useAgents } from './useAgents';
import { useAgentHistory } from './useAgentHistory';
import { useModels } from '../models/useModels';
import { useEffect, useRef, useState } from 'react';
import {
  AGENT_LIMITS, DEFAULT_AGENT_POLICY_ID, agentDraftSchema, type AgentDefinition,
} from '../../../shared/agent-definition';
import { parsePortableAgentDraftJson } from '../../../shared/agent-portable';
import {
  AGENT_GENERATION_LIMITS, buildAgentGenerationPrompt, parseGeneratedAgentDraft,
} from '../../../shared/agent-generation';
import {
  AGENT_TEMPLATES, DEFAULT_EXECUTION_CONFIG, findAgentTemplate,
} from './agent-templates';
import { downloadAgentDraft } from './agent-transfer';
import type { ToolCatalogEntry } from '../../../shared/ipc';

type CreateDraft = {
  name: string;
  description: string;
  systemPrompt: string;
  modelConfigId: string;
  toolIds: string[];
  maxIterations: number;
  timeoutSeconds: number;
  maxToolCalls: number;
  memoryMode: 'none' | 'session';
};

function blankDraft(): CreateDraft {
  return {
    name: '', description: '', systemPrompt: '', modelConfigId: '', toolIds: [],
    maxIterations: DEFAULT_EXECUTION_CONFIG.maxIterations,
    timeoutSeconds: DEFAULT_EXECUTION_CONFIG.timeoutMs / 1000,
    maxToolCalls: DEFAULT_EXECUTION_CONFIG.maxToolCalls,
    memoryMode: 'none',
  };
}

export function AgentsPage({ navigate }: { navigate: Navigate }) {
  const [query, setQuery] = useState('');
  const [afterId, setAfterId] = useState<string | undefined>();
  const [historyId, setHistoryId] = useState<string | undefined>();
  const [historyAfterVersion, setHistoryAfterVersion] = useState<number | undefined>();
  const [editing, setEditing] = useState<AgentDefinition | undefined>();
  const [saving, setSaving] = useState(false);
  const [writeError, setWriteError] = useState(false);
  const [creating, setCreating] = useState(false);
  const [templateId, setTemplateId] = useState('');
  const [toolCatalog, setToolCatalog] = useState<readonly ToolCatalogEntry[]>([]);
  const [draft, setDraft] = useState<CreateDraft>(blankDraft);
  const [createError, setCreateError] = useState<string | undefined>();
  const [importNotice, setImportNotice] = useState<{ kind: 'success' | 'error'; text: string }>();
  const importInput = useRef<HTMLInputElement>(null);
  const [generationText, setGenerationText] = useState('');
  const [generating, setGenerating] = useState(false);
  const [generationNotice, setGenerationNotice] = useState<string>();
  const [generationError, setGenerationError] = useState<string>();
  const generationSeq = useRef(0);
  const agents = useAgents({ limit: 20, ...(query ? { query } : {}), ...(afterId ? { afterId } : {}) });
  const history = useAgentHistory(historyId, historyAfterVersion);
  const models = useModels({ limit: 100 });
  useEffect(() => {
    const api = window.aether;
    if (!api || typeof api.listTools !== 'function') return;
    let active = true;
    void api.listTools().then((result) => {
      if (active && result.ok) setToolCatalog(result.data);
    }).catch(() => undefined);
    return () => { active = false; };
  }, []);
  const modelItems = models.status === 'ready' ? models.page.items : [];
  const canCreate = !saving && draft.name.trim().length > 0
    && draft.systemPrompt.trim().length > 0 && draft.modelConfigId.length > 0;

  const applyTemplate = (id: string) => {
    setTemplateId(id);
    setGenerationNotice(undefined);
    setGenerationError(undefined);
    const template = findAgentTemplate(id);
    setDraft((current) => template ? {
      ...current,
      name: template.label,
      description: template.description,
      systemPrompt: template.systemPrompt,
      toolIds: [],
      maxIterations: template.executionConfig.maxIterations,
      timeoutSeconds: template.executionConfig.timeoutMs / 1000,
      maxToolCalls: template.executionConfig.maxToolCalls,
      memoryMode: 'none',
    } : {
      ...current, name: '', description: '', systemPrompt: '', toolIds: [],
      maxIterations: DEFAULT_EXECUTION_CONFIG.maxIterations,
      timeoutSeconds: DEFAULT_EXECUTION_CONFIG.timeoutMs / 1000,
      maxToolCalls: DEFAULT_EXECUTION_CONFIG.maxToolCalls,
      memoryMode: 'none',
    });
  };

  const toggleCreate = () => {
    if (generating) {
      generationSeq.current += 1;
      if (draft.modelConfigId)
        void window.aether?.cancelModelInvocation({ modelConfigId: draft.modelConfigId });
      setGenerating(false);
    }
    setCreating((current) => !current);
    setCreateError(undefined);
    setImportNotice(undefined);
    setGenerationNotice(undefined);
    setGenerationError(undefined);
  };

  const importDraft = async (file: File | undefined) => {
    if (!file) return;
    setImportNotice(undefined);
    setCreateError(undefined);
    if (file.size > AGENT_LIMITS.importBytes) {
      setImportNotice({ kind: 'error', text: 'Draft exceeds the 64 KiB import limit.' });
      return;
    }
    let text: string;
    try {
      text = await file.text();
    } catch {
      setImportNotice({ kind: 'error', text: 'The draft could not be read.' });
      return;
    }
    const parsed = parsePortableAgentDraftJson(text);
    if (!parsed.ok) {
      setImportNotice({ kind: 'error', text: 'The draft is not a valid agent draft.' });
      return;
    }
    setGenerationNotice(undefined);
    setGenerationError(undefined);
    setDraft({
      name: parsed.data.name,
      description: parsed.data.description,
      systemPrompt: parsed.data.systemPrompt,
      modelConfigId: '',
      toolIds: [...parsed.data.toolIds],
      maxIterations: parsed.data.executionConfig.maxIterations,
      timeoutSeconds: parsed.data.executionConfig.timeoutMs / 1000,
      maxToolCalls: parsed.data.executionConfig.maxToolCalls,
      memoryMode: parsed.data.memoryConfig.mode,
    });
    setTemplateId('');
    setCreating(true);
    setImportNotice({
      kind: 'success',
      text: 'Imported draft. Choose a model and save to create a new agent.',
    });
  };

  const cancelGeneration = () => {
    generationSeq.current += 1;
    if (draft.modelConfigId)
      void window.aether?.cancelModelInvocation({ modelConfigId: draft.modelConfigId });
    setGenerating(false);
    setGenerationNotice('Generation cancelled. Edit the description and retry when ready.');
    setGenerationError(undefined);
  };

  const generate = async () => {
    if (!window.aether) return;
    const prompt = buildAgentGenerationPrompt(generationText);
    if (!prompt) {
      setGenerationError('Describe the agent in 1–2000 characters.');
      return;
    }
    if (!draft.modelConfigId) {
      setGenerationError('Choose a model before generating a draft.');
      return;
    }
    const seq = generationSeq.current + 1;
    generationSeq.current = seq;
    setGenerating(true);
    setGenerationError(undefined);
    setGenerationNotice(undefined);
    try {
      const result = await window.aether.invokeModel({
        modelConfigId: draft.modelConfigId, prompt,
      });
      if (seq !== generationSeq.current) return;
      if (!result.ok) {
        setGenerationError('Draft generation failed.');
        return;
      }
      if (result.data.truncated) {
        setGenerationError('The model response was truncated. Try a shorter description.');
        return;
      }
      const parsed = parseGeneratedAgentDraft(result.data.text);
      if (!parsed.ok) {
        setGenerationError('The model did not return a valid agent draft.');
        return;
      }
      setDraft((current) => ({
        ...current,
        name: parsed.data.name,
        description: parsed.data.description,
        systemPrompt: parsed.data.systemPrompt,
        toolIds: [],
        maxIterations: parsed.data.executionConfig.maxIterations,
        timeoutSeconds: parsed.data.executionConfig.timeoutMs / 1000,
        maxToolCalls: parsed.data.executionConfig.maxToolCalls,
        memoryMode: parsed.data.memoryConfig.mode,
      }));
      setTemplateId('');
      setGenerationNotice('Generated draft applied. Review the fields and save to create it.');
    } catch {
      if (seq === generationSeq.current) setGenerationError('Draft generation failed.');
    } finally {
      if (seq === generationSeq.current) setGenerating(false);
    }
  };

  const create = async () => {
    if (!window.aether) return;
    const parsed = agentDraftSchema.safeParse({
      name: draft.name,
      description: draft.description,
      systemPrompt: draft.systemPrompt,
      modelConfigId: draft.modelConfigId,
      toolIds: draft.toolIds,
      policyId: DEFAULT_AGENT_POLICY_ID,
      executionConfig: {
        maxIterations: draft.maxIterations,
        timeoutMs: Math.round(draft.timeoutSeconds * 1000),
        maxToolCalls: draft.maxToolCalls,
      },
      memoryConfig: { mode: draft.memoryMode },
    });
    if (!parsed.success) {
      setCreateError('Check the required fields and limits.');
      return;
    }
    setSaving(true);
    setCreateError(undefined);
    try {
      const result = await window.aether.createAgent(parsed.data);
      if (!result.ok) {
        setCreateError('Agent could not be created. Check its name and model.');
        return;
      }
      setCreating(false);
      setTemplateId('');
      setDraft(blankDraft());
      setImportNotice(undefined);
      setGenerationNotice(undefined);
      setGenerationError(undefined);
      agents.retry();
    } catch {
      setCreateError('Agent could not be created.');
    } finally {
      setSaving(false);
    }
  };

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
  return <><PageHeader title="Agents" description="Define a purpose. Choose a model. Set clear boundaries."
    action={<div className="agent-actions">
      <Button icon={Plus} variant="primary" onClick={toggleCreate}
        aria-expanded={creating} aria-describedby="agent-note">New agent</Button>
      <Button icon={Upload} variant="secondary" onClick={() => importInput.current?.click()}
        disabled={generating}>
        Import draft
      </Button>
    </div>} />
    <input ref={importInput} type="file" accept=".json,application/json" tabIndex={-1}
      aria-label="Import agent draft file" className="visually-hidden"
      onChange={(event) => {
        const file = event.target.files?.[0];
        event.target.value = '';
        void importDraft(file);
      }} />
    {importNotice && <p role={importNotice.kind === 'error' ? 'alert' : 'status'}
      className={importNotice.kind === 'error' ? 'model-test-error' : 'availability-note'}>
      {importNotice.text}
    </p>}
    {creating && <section className="settings-section agent-editor" aria-label="Create agent">
      <h2>Create an agent</h2>
      <p className="model-editor-note">Templates fill the form. Creating an agent stores configuration
        only; it does not start a runtime, attach tools or approve any operation.</p>
      <div className="agent-generation">
        <label htmlFor="agent-generation-text">Describe the agent for generation
          <textarea id="agent-generation-text" rows={3}
            maxLength={AGENT_GENERATION_LIMITS.descriptionChars}
            value={generationText} disabled={saving || generating}
            placeholder="e.g. Review pull requests for security risks and summarize findings."
            onChange={(event) => setGenerationText(event.target.value)} />
        </label>
        <div className="model-actions">
          <Button icon={Sparkles} variant="secondary" onClick={() => void generate()}
            disabled={saving || generating || generationText.trim().length === 0
              || draft.modelConfigId.length === 0}>
            Generate draft
          </Button>
          {generating && <Button variant="ghost" onClick={cancelGeneration}>Cancel generation</Button>}
        </div>
        <p className="model-editor-note">One bounded model call. Output is untrusted JSON: it fills the
          form only, never saves, runs or grants tools. Choose a model first.</p>
        {generationNotice && <p role="status" className="availability-note">{generationNotice}</p>}
        {generationError && <p role="alert" className="model-test-error">{generationError}</p>}
      </div>
      <div className="agent-form-grid">
        <label htmlFor="agent-template">Template
          <select id="agent-template" value={templateId} disabled={saving || generating}
            onChange={(event) => applyTemplate(event.target.value)}>
            <option value="">Start from scratch</option>
            {AGENT_TEMPLATES.map((template) =>
              <option key={template.id} value={template.id}>{template.label}</option>)}
          </select>
        </label>
        <label htmlFor="create-agent-model">Model
          <select id="create-agent-model" value={draft.modelConfigId} disabled={saving || generating}
            onChange={(event) => setDraft((current) => ({ ...current, modelConfigId: event.target.value }))}>
            <option value="">Choose a model</option>
            {modelItems.map((model) =>
              <option key={model.id} value={model.id}>{model.name} · {model.modelName}</option>)}
          </select>
        </label>
        <label className="agent-form-wide" htmlFor="create-agent-name">Name
          <input id="create-agent-name" value={draft.name} maxLength={AGENT_LIMITS.name}
            disabled={saving}
            onChange={(event) => setDraft((current) => ({ ...current, name: event.target.value }))} />
        </label>
        <label className="agent-form-wide" htmlFor="create-agent-description">Description
          <textarea id="create-agent-description" value={draft.description} rows={2}
            maxLength={AGENT_LIMITS.description} disabled={saving}
            onChange={(event) => setDraft((current) => ({ ...current, description: event.target.value }))} />
        </label>
        <label className="agent-form-wide" htmlFor="create-agent-prompt">System prompt
          <textarea id="create-agent-prompt" value={draft.systemPrompt} rows={6}
            maxLength={AGENT_LIMITS.systemPrompt} disabled={saving}
            onChange={(event) => setDraft((current) => ({ ...current, systemPrompt: event.target.value }))} />
        </label>
        <div className="agent-form-wide">
          <details>
            <summary>Limits and memory</summary>
            <div className="agent-form-grid">
              <label htmlFor="create-agent-iterations">Max iterations
                <input id="create-agent-iterations" type="number" min={1} max={AGENT_LIMITS.maxIterations}
                  value={draft.maxIterations} disabled={saving}
                  onChange={(event) => setDraft((current) => ({ ...current,
                    maxIterations: Number(event.target.value) }))} />
              </label>
              <label htmlFor="create-agent-timeout">Timeout (seconds)
                <input id="create-agent-timeout" type="number" min={1} max={3600}
                  value={draft.timeoutSeconds} disabled={saving}
                  onChange={(event) => setDraft((current) => ({ ...current,
                    timeoutSeconds: Number(event.target.value) }))} />
              </label>
              <label htmlFor="create-agent-tool-calls">Max tool calls
                <input id="create-agent-tool-calls" type="number" min={0} max={AGENT_LIMITS.maxToolCalls}
                  value={draft.maxToolCalls} disabled={saving}
                  onChange={(event) => setDraft((current) => ({ ...current,
                    maxToolCalls: Number(event.target.value) }))} />
              </label>
              <label htmlFor="create-agent-tools">Tool IDs (comma separated)
                <input id="create-agent-tools" type="text" value={draft.toolIds.join(', ')}
                  disabled={saving} placeholder="workspace.list, workspace.stat"
                  onChange={(event) => setDraft((current) => ({ ...current,
                    toolIds: event.target.value.split(',').map((value) => value.trim())
                      .filter((value) => /^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/u.test(value)) }))} />
              </label>
              {toolCatalog.length > 0 && <fieldset className="agent-form-wide">
                <legend>Registered tools</legend>
                {toolCatalog.map((tool) => <label key={tool.id} htmlFor={`create-tool-${tool.id}`}>
                  <input id={`create-tool-${tool.id}`} type="checkbox"
                    checked={draft.toolIds.includes(tool.id)} disabled={saving}
                    onChange={(event) => setDraft((current) => ({ ...current,
                      toolIds: event.target.checked
                        ? [...current.toolIds, tool.id]
                        : current.toolIds.filter((id) => id !== tool.id) }))} />
                  {' '}{tool.id} · {tool.riskLevel} · {tool.requiredPermissions.join(', ') || 'no permission'}
                </label>)}
              </fieldset>}
              <label htmlFor="create-agent-memory">Memory
                <select id="create-agent-memory" value={draft.memoryMode} disabled={saving}
                  onChange={(event) => setDraft((current) => ({ ...current,
                    memoryMode: event.target.value as CreateDraft['memoryMode'] }))}>
                  <option value="none">None</option>
                  <option value="session">Session</option>
                </select>
              </label>
            </div>
          </details>
        </div>
      </div>
      <p className="model-editor-note">Policy: Trusted tools v2 (default deny). Requested tools never grant
        access; tool calls remain unavailable.</p>
      {draft.toolIds.length > 0 && <p className="model-editor-note">Requested tools (not granted):
        {' '}{draft.toolIds.join(', ')}</p>}
      {models.status === 'loading' && <p role="status">Loading model configurations.</p>}
      {models.status === 'error' && <p role="alert" className="model-test-error">
        Model configurations could not be loaded.</p>}
      {models.status === 'unavailable' && <p role="alert" className="model-test-error">
        Desktop model data is unavailable.</p>}
      {models.status === 'ready' && modelItems.length === 0 && <div className="agent-form-wide" role="status">
        <p>Save a model configuration before creating an agent.</p>
        <Button variant="ghost" onClick={() => navigate('models')}>Open Models</Button>
      </div>}
      <div className="model-actions">
        <Button variant="primary" onClick={() => void create()} disabled={!canCreate}>
          {saving ? 'Creating agent' : 'Create agent'}
        </Button>
        <Button variant="ghost" onClick={toggleCreate} disabled={saving}>Cancel</Button>
      </div>
      {createError && <p role="alert" className="model-test-error">{createError}</p>}
    </section>}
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
        <div><h3 data-no-translate>{agent.name}</h3><p data-no-translate>{agent.description || 'No description'}</p>
          <span className="agent-meta">Version {agent.version} · Model {agent.modelConfigId}</span></div>
        <div className="agent-row-actions">
          <Button icon={Download} variant="ghost" onClick={() => downloadAgentDraft(agent)}>
            Export
          </Button>
          <Button icon={ChevronRight} variant="ghost" onClick={() => {
            setHistoryId(historyId === agent.id ? undefined : agent.id);
            setHistoryAfterVersion(undefined);
          }} aria-expanded={historyId === agent.id}>
            {historyId === agent.id ? 'Hide history' : 'View history'}
          </Button>
        </div></article>)}
    </section>}
    {historyId && <section className="agent-history" aria-label="Agent version history">
      <h2>Version history</h2>
      {history.status === 'loading' && <LoadingState />}
      {history.status === 'error' && <p role="alert">Version history is unavailable.</p>}
      {history.status === 'unavailable' && <p role="alert">Desktop data unavailable.</p>}
      {history.status === 'ready' && history.page.items.map((item) =>
        <article className="history-row" key={`${item.agentId}-${item.version}`}>
          <strong>Version {item.version}</strong><span data-no-translate>{item.definition.name}</span>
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
        <label htmlFor="edit-agent-tools">Tool IDs (comma separated)</label>
        <input id="edit-agent-tools" value={editing.toolIds.join(', ')}
          onChange={(event) => setEditing({ ...editing,
            toolIds: event.target.value.split(',').map((value) => value.trim())
              .filter((value) => /^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/u.test(value)) })} />
        {toolCatalog.length > 0 && <fieldset className="agent-form-wide">
          <legend>Registered tools</legend>
          {toolCatalog.map((tool) => <label key={tool.id} htmlFor={`edit-tool-${tool.id}`}>
            <input id={`edit-tool-${tool.id}`} type="checkbox"
              checked={editing.toolIds.includes(tool.id)}
              onChange={(event) => setEditing({ ...editing, toolIds: event.target.checked
                ? [...editing.toolIds, tool.id]
                : editing.toolIds.filter((id) => id !== tool.id) })} />
            {' '}{tool.id} · {tool.riskLevel}
          </label>)}
        </fieldset>}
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
    <p className="availability-note" id="agent-note">Agents store configuration only. Imported drafts are
      saved only after you choose a model and confirm; runtime execution and tool calls remain
      unavailable.</p></>;
}