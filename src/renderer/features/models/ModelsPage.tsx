import {
  Boxes, Cloud, KeyRound, MessageSquare, Monitor, Pencil, Plus, Trash2,
} from 'lucide-react';
import { useState } from 'react';
import { Button, Card, EmptyState, ErrorState, LoadingState, PageHeader, StatusBadge } from '../../components/ui';
import { failure, type ErrorCode } from '../../../shared/result';
import type { ModelConfigDraft, PublicModelConfig } from '../../../shared/model-config';
import { MODEL_INVOCATION_LIMITS } from '../../../shared/model-invocation';
import { useModels } from './useModels';
import { idleModelConnectionTest, useModelConnectionTest } from './useModelConnectionTest';
import { idleModelInvocation, useModelInvocation } from './useModelInvocation';

function testMessage(code: ErrorCode) {
  return failure(code).error.message;
}

type Editor =
  | { mode: 'create'; draft: ModelConfigDraft }
  | { mode: 'edit'; id: string; version: number; draft: ModelConfigDraft };

type CredentialEditor = {
  id: string; version: number; name: string; secret: string;
};

type PromptEditor = {
  id: string; name: string; prompt: string;
};

function blankDraft(): ModelConfigDraft {
  return {
    name: '',
    providerType: 'openai-compatible',
    baseUrl: '',
    modelName: '',
    capabilities: { streaming: true, toolCalling: false },
  };
}

function draftFor(model: PublicModelConfig): ModelConfigDraft {
  return {
    name: model.name,
    providerType: model.providerType,
    baseUrl: model.baseUrl,
    modelName: model.modelName,
    capabilities: { ...model.capabilities },
  };
}

export function ModelsPage() {
  const models = useModels();
  const tests = useModelConnectionTest();
  const prompts = useModelInvocation();
  const [promptEditor, setPromptEditor] = useState<PromptEditor | undefined>();
  const [editor, setEditor] = useState<Editor | undefined>();
  const [saving, setSaving] = useState(false);
  const [deletingId, setDeletingId] = useState<string | undefined>();
  const [writeError, setWriteError] = useState<string | undefined>();
  const [credentialEditor, setCredentialEditor] = useState<CredentialEditor | undefined>();
  const [credentialBusy, setCredentialBusy] = useState(false);
  const [credentialNotice, setCredentialNotice] = useState<string | undefined>();

  const openCreate = () => {
    setWriteError(undefined);
    setCredentialEditor(undefined);
    setCredentialNotice(undefined);
    setPromptEditor(undefined);
    setEditor({ mode: 'create', draft: blankDraft() });
  };

  const openEdit = (model: PublicModelConfig) => {
    setWriteError(undefined);
    setCredentialEditor(undefined);
    setCredentialNotice(undefined);
    setPromptEditor(undefined);
    setEditor({ mode: 'edit', id: model.id, version: model.version, draft: draftFor(model) });
  };

  const openCredential = (model: PublicModelConfig) => {
    setWriteError(undefined);
    setEditor(undefined);
    setCredentialNotice(undefined);
    setPromptEditor(undefined);
    setCredentialEditor({
      id: model.id, version: model.version, name: model.name, secret: '',
    });
  };

  const openPrompt = (model: PublicModelConfig) => {
    setWriteError(undefined);
    setEditor(undefined);
    setCredentialEditor(undefined);
    setCredentialNotice(undefined);
    prompts.reset(model.id);
    setPromptEditor({ id: model.id, name: model.name, prompt: '' });
  };

  const runPrompt = async () => {
    if (!promptEditor || promptEditor.prompt.trim().length === 0) return;
    await prompts.invoke(promptEditor.id, promptEditor.prompt);
  };

  const updateDraft = (patch: Partial<ModelConfigDraft>) => {
    setEditor((current) => current
      ? { ...current, draft: { ...current.draft, ...patch } }
      : current);
  };

  const updateCapability = (key: keyof ModelConfigDraft['capabilities'], value: boolean) => {
    setEditor((current) => current
      ? { ...current, draft: { ...current.draft, capabilities: { ...current.draft.capabilities, [key]: value } } }
      : current);
  };

  const save = async () => {
    if (!editor || !window.aether) return;
    setSaving(true);
    setWriteError(undefined);
    try {
      const result = editor.mode === 'create'
        ? await window.aether.createModel(editor.draft)
        : await window.aether.updateModel({
          id: editor.id, expectedVersion: editor.version, draft: editor.draft,
        });
      if (!result.ok) {
        setWriteError(failure(result.error.code).error.message);
        return;
      }
      if (editor.mode === 'edit') {
        tests.reset(editor.id);
        prompts.reset(editor.id);
      }
      setEditor(undefined);
      models.retry();
    } catch {
      setWriteError(failure('IPC_UNAVAILABLE').error.message);
    } finally {
      setSaving(false);
    }
  };

  const remove = async (model: PublicModelConfig) => {
    if (!window.aether || !window.confirm(`Delete ${model.name}? This removes the saved model configuration.`)) return;
    setDeletingId(model.id);
    setWriteError(undefined);
    try {
      const result = await window.aether.deleteModel({ id: model.id, expectedVersion: model.version });
      if (!result.ok) {
        setWriteError(failure(result.error.code).error.message);
        return;
      }
      tests.reset(model.id);
      prompts.reset(model.id);
      setEditor(undefined);
      setCredentialEditor(undefined);
      setPromptEditor((current) => current?.id === model.id ? undefined : current);
      setCredentialNotice(undefined);
      models.retry();
    } catch {
      setWriteError(failure('IPC_UNAVAILABLE').error.message);
    } finally {
      setDeletingId(undefined);
    }
  };

  const saveCredential = async () => {
    if (!credentialEditor || !window.aether) return;
    setCredentialBusy(true);
    setWriteError(undefined);
    setCredentialNotice(undefined);
    try {
      const result = await window.aether.saveModelCredential({
        id: credentialEditor.id,
        expectedVersion: credentialEditor.version,
        secret: credentialEditor.secret,
      });
      if (!result.ok) {
        setWriteError(failure(result.error.code).error.message);
        return;
      }
      tests.reset(credentialEditor.id);
      prompts.reset(credentialEditor.id);
      setCredentialEditor(undefined);
      setCredentialNotice('Credential saved. It is not displayed after saving.');
      models.retry();
    } catch {
      setWriteError(failure('IPC_UNAVAILABLE').error.message);
    } finally {
      setCredentialBusy(false);
    }
  };

  const promptState = promptEditor
    ? prompts.states[promptEditor.id] ?? idleModelInvocation
    : idleModelInvocation;
  const promptRunning = promptState.status === 'running';
  const anyPromptRunning = Object.values(prompts.states)
    .some((state) => state.status === 'running');

  const removeCredential = async () => {
    if (!credentialEditor || !window.aether
      || !window.confirm(`Remove the saved credential for ${credentialEditor.name}?`)) return;
    setCredentialBusy(true);
    setWriteError(undefined);
    setCredentialNotice(undefined);
    try {
      const result = await window.aether.deleteModelCredential({
        id: credentialEditor.id,
        expectedVersion: credentialEditor.version,
      });
      if (!result.ok) {
        setWriteError(failure(result.error.code).error.message);
        return;
      }
      tests.reset(credentialEditor.id);
      prompts.reset(credentialEditor.id);
      setCredentialEditor(undefined);
      setCredentialNotice('Credential removed.');
      models.retry();
    } catch {
      setWriteError(failure('IPC_UNAVAILABLE').error.message);
    } finally {
      setCredentialBusy(false);
    }
  };

  return <><PageHeader title="Models" description="One workspace for local and cloud model configurations."
    action={<Button icon={Plus} variant="primary" onClick={openCreate}
      disabled={models.status !== 'ready' || credentialBusy || anyPromptRunning}
      aria-describedby="model-note">Add model</Button>} />
    {writeError && <p className="model-test-message model-test-error" role="alert">{writeError}</p>}
    {credentialNotice && <p className="model-test-message model-test-success" role="status">
      {credentialNotice}
    </p>}
    {models.status === 'loading' && <LoadingState />}
    {models.status === 'error' && <ErrorState retry={models.retry} />}
    {models.status === 'unavailable' && <EmptyState icon={Boxes} title="Desktop data unavailable"
      description="Model configurations can only be loaded from the desktop application." />}
    {models.status === 'ready' && models.page.items.length === 0 && <EmptyState icon={Boxes}
      title="No model configurations loaded" description="Add a model configuration to connect to a cloud or local provider." />}
    {models.status === 'ready' && models.page.items.length > 0 && <section className="model-list" aria-label="Model configurations">
      {models.page.items.map((model) => {
        const testState = tests.states[model.id] ?? idleModelConnectionTest;
        const testing = testState.status === 'testing';
        const invocationState = prompts.states[model.id] ?? idleModelInvocation;
        const invoking = invocationState.status === 'running';
        const badge = testState.status === 'success' ? 'Connected'
          : testState.status === 'error' ? 'Failed'
            : testState.status === 'cancelled' ? 'Cancelled'
              : testState.status === 'testing' ? 'Testing' : 'Saved';
        const tone = testState.status === 'success' ? 'success'
          : testState.status === 'error' ? 'danger'
            : testState.status === 'testing' || testState.status === 'cancelled' ? 'warning' : 'neutral';
        const action = testState.status === 'success' ? 'Test again'
          : testState.status === 'error' || testState.status === 'cancelled' ? 'Retry test'
            : testState.status === 'testing' && testState.cancelling ? 'Cancelling'
              : testState.status === 'testing' ? 'Testing' : 'Test connection';

        return <article className="model-row" key={model.id}>
          <div className="model-row-body">
            <h2 data-no-translate>{model.name}</h2>
            <p data-no-translate>{model.providerType} · {model.modelName}</p>
            <small data-no-translate>{model.baseUrl}</small>
            <small className="model-credential-state">
              {model.credentialBound ? 'Credential saved' : 'No credential saved'}
            </small>
            <div className="model-actions">
              <Button variant="secondary" onClick={() => void tests.test(model.id)}
                disabled={testing || invoking || anyPromptRunning || credentialBusy
                  || credentialEditor !== undefined}>
                {action}
              </Button>
              {testing && <Button variant="ghost" onClick={() => void tests.cancel(model.id)}
                disabled={testState.cancelling}>Cancel</Button>}
              <Button icon={MessageSquare} variant="ghost" onClick={() => openPrompt(model)}
                aria-label={`Run prompt with ${model.name}`}
                disabled={saving || testing || invoking || anyPromptRunning
                  || deletingId === model.id || credentialBusy || credentialEditor !== undefined}>
                {invoking ? 'Prompt running' : 'Prompt'}
              </Button>
              <Button icon={KeyRound} variant="ghost" onClick={() => openCredential(model)}
                disabled={saving || testing || invoking || anyPromptRunning
                  || deletingId === model.id || credentialBusy || credentialEditor !== undefined}>
                Credential
              </Button>
              <Button icon={Pencil} variant="ghost" onClick={() => openEdit(model)}
                disabled={saving || testing || invoking || anyPromptRunning
                  || deletingId === model.id || credentialBusy || credentialEditor !== undefined}>
                Edit
              </Button>
              <Button icon={Trash2} variant="ghost" onClick={() => void remove(model)}
                disabled={saving || testing || invoking || anyPromptRunning
                  || deletingId === model.id || credentialBusy || credentialEditor !== undefined}>
                {deletingId === model.id ? 'Deleting' : 'Delete'}
              </Button>
            </div>
            {testState.status === 'success' && <p className="model-test-message model-test-success" role="status">
              Connected in {testState.result.latencyMs} ms. Credentials stayed in the desktop process.
            </p>}
            {testState.status === 'error' && <p className="model-test-message model-test-error" role="alert">
              {testMessage(testState.code)}
            </p>}
            {testState.status === 'cancelled' && <p className="model-test-message" role="status">
              Connection test cancelled.
            </p>}
          </div>
          <StatusBadge tone={tone}>{badge}</StatusBadge>
        </article>;
      })}
    </section>}
    {credentialEditor && <section className="settings-section model-editor" aria-label="Model credential">
      <h2>Credential for {credentialEditor.name}</h2>
      <p className="model-editor-note">The value is sent only to the desktop Main process and is never
        displayed after saving. Saving replaces any credential already bound to this model.</p>
      <div className="model-form-grid">
        <label className="model-credential-field" htmlFor="model-credential">API credential
          <input id="model-credential" type="password" value={credentialEditor.secret}
            autoComplete="new-password" spellCheck={false} maxLength={8192}
            onChange={(event) => setCredentialEditor((current) => current
              ? { ...current, secret: event.target.value } : current)} />
        </label>
      </div>
      <div className="model-actions">
        <Button variant="primary" onClick={() => void saveCredential()}
          disabled={credentialBusy || credentialEditor.secret.length === 0}>
          {credentialBusy ? 'Saving credential' : 'Save credential'}
        </Button>
        <Button variant="secondary" onClick={() => void removeCredential()} disabled={credentialBusy}>
          Remove credential
        </Button>
        <Button variant="ghost" onClick={() => setCredentialEditor(undefined)}
          disabled={credentialBusy}>Cancel</Button>
      </div>
    </section>}
    {promptEditor && <section className="settings-section model-editor"
      aria-label={`Model prompt for ${promptEditor.name}`}>
      <h2>Run prompt for {promptEditor.name}</h2>
      <p className="model-editor-note">Send one bounded prompt to the selected provider. The prompt is
        not saved and does not start an Agent, use tools or persist a conversation.</p>
      <div className="model-form-grid">
        <label className="model-credential-field" htmlFor="model-prompt">Test prompt
          <textarea id="model-prompt" rows={4} maxLength={MODEL_INVOCATION_LIMITS.promptChars}
            value={promptEditor.prompt}
            onChange={(event) => setPromptEditor((current) => current
              ? { ...current, prompt: event.target.value } : current)} />
        </label>
      </div>
      <div className="model-actions">
        <Button variant="primary" onClick={() => void runPrompt()}
          disabled={promptRunning || promptEditor.prompt.trim().length === 0}>
          {promptRunning ? 'Running prompt' : 'Run prompt'}
        </Button>
        {promptRunning && <Button variant="ghost" onClick={() => void prompts.cancel(promptEditor.id)}
          disabled={promptState.status === 'running' && promptState.cancelling === true}>
          Cancel
        </Button>}
        <Button variant="ghost" onClick={() => setPromptEditor(undefined)}
          disabled={promptRunning}>Close</Button>
      </div>
      {promptState.status === 'success' && <div className="model-response-block">
        <p className="model-test-message model-test-success" role="status">
          Responded in {promptState.result.latencyMs} ms.
          {promptState.result.truncated ? ' The response was truncated to the public limit.' : ''}
        </p>
        <pre className="model-response" aria-label="Model response">{promptState.result.text}</pre>
      </div>}
      {promptState.status === 'error' && <p className="model-test-message model-test-error" role="alert">
        {testMessage(promptState.code)}
      </p>}
      {promptState.status === 'cancelled' && <p className="model-test-message" role="status">
        Model invocation cancelled.
      </p>}
    </section>}
    {editor && <section className="settings-section model-editor" aria-label={editor.mode === 'create' ? 'Add model' : 'Edit model'}>
      <h2>{editor.mode === 'create' ? 'Add a model' : 'Edit model'}</h2>
      <div className="model-form-grid">
        <label htmlFor="model-name">Name
          <input id="model-name" value={editor.draft.name} maxLength={100} required
            onChange={(event) => updateDraft({ name: event.target.value })} />
        </label>
        <label htmlFor="model-provider">Provider
          <select id="model-provider" value={editor.draft.providerType}
            onChange={(event) => updateDraft({ providerType: event.target.value as ModelConfigDraft['providerType'] })}>
            <option value="openai-compatible">OpenAI-compatible</option>
            <option value="ollama">Ollama</option>
          </select>
        </label>
        <label htmlFor="model-base-url">Endpoint URL
          <input id="model-base-url" type="url" value={editor.draft.baseUrl} maxLength={2048} required
            placeholder={editor.draft.providerType === 'ollama' ? 'http://127.0.0.1:11434' : 'https://api.example.com/v1'}
            onChange={(event) => updateDraft({ baseUrl: event.target.value })} />
        </label>
        <label htmlFor="model-name-field">Model name
          <input id="model-name-field" value={editor.draft.modelName} maxLength={200} required
            onChange={(event) => updateDraft({ modelName: event.target.value })} />
        </label>
      </div>
      <fieldset className="model-capabilities">
        <legend>Capabilities</legend>
        <label><input type="checkbox" checked={editor.draft.capabilities.streaming}
          onChange={(event) => updateCapability('streaming', event.target.checked)} />Streaming</label>
        <label><input type="checkbox" checked={editor.draft.capabilities.toolCalling}
          onChange={(event) => updateCapability('toolCalling', event.target.checked)} />Tool calling</label>
      </fieldset>
      <p className="model-editor-note">Credentials are not edited here. Changing provider, endpoint or model name clears any existing credential binding.</p>
      <div className="model-actions">
        <Button variant="primary" onClick={() => void save()}
          disabled={saving || !editor.draft.name.trim() || !editor.draft.baseUrl.trim() || !editor.draft.modelName.trim()}>
          {saving ? 'Saving' : editor.mode === 'create' ? 'Create model' : 'Save changes'}
        </Button>
        <Button variant="ghost" onClick={() => setEditor(undefined)} disabled={saving}>Cancel</Button>
      </div>
    </section>}
    <p className="availability-note" id="model-note">Model configuration create, edit and delete run through the desktop Main process. Credentials are encrypted by the desktop credential store and never returned to this page; changing a target clears any existing credential binding.</p>
    <h2 className="section-heading">Provider support</h2><div className="card-grid two-columns">
      <Card title="OpenAI-compatible" icon={Cloud}><StatusBadge tone="success">Connection test</StatusBadge>
        <p>Saved cloud configurations are tested against the provider's models endpoint.</p></Card>
      <Card title="Ollama" icon={Monitor}><StatusBadge tone="success">Connection test</StatusBadge>
        <p>Saved local configurations are tested against the Ollama tags endpoint.</p></Card>
    </div></>;
}
