// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { App } from '../src/renderer/App';
import { DEFAULT_AGENT_POLICY_ID } from '../src/shared/agent-definition';
import { serializeAgentDraft } from '../src/shared/agent-portable';
import { errorCodeSchema, failure } from '../src/shared/result';

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function bridge(getAppInfo = vi.fn().mockResolvedValue({ ok: true, data: { name: 'Aether Agent Studio', version: '0.1.0' } }),
  overrides: Record<string, unknown> = {}) {
  const listAgents = vi.fn().mockResolvedValue({ ok: true, data: { items: [] } });
  const getAgent = vi.fn().mockResolvedValue({ ok: false, error: failure('NOT_FOUND').error });
  const listAgentHistory = vi.fn().mockResolvedValue({ ok: true, data: { items: [] } });
  const listModels = vi.fn().mockResolvedValue({ ok: true, data: { items: [] } });
  const listTools = vi.fn().mockResolvedValue({ ok: true, data: [] });
  const listRuns = vi.fn().mockResolvedValue({ ok: true, data: { items: [], next: null } });
  const getRun = vi.fn().mockResolvedValue({ ok: false, error: failure('NOT_FOUND').error });
  const listApprovals = vi.fn().mockResolvedValue({ ok: true, data: [] });
  const resolveApproval = vi.fn().mockResolvedValue({ ok: true, data: {} });
  const findApprovalRun = vi.fn().mockResolvedValue({ ok: false, error: failure('NOT_FOUND').error });
  const startRun = vi.fn().mockResolvedValue({ ok: false, error: failure('INTERNAL_ERROR').error });
  const cancelRun = vi.fn().mockResolvedValue({ ok: true, data: { cancelled: false } });
  const startToolRun = vi.fn().mockResolvedValue({ ok: false, error: failure('INTERNAL_ERROR').error });
  const resumeToolRun = vi.fn().mockResolvedValue({ ok: false, error: failure('INTERNAL_ERROR').error });
  const resumeModelRun = vi.fn().mockResolvedValue({ ok: false, error: failure('INTERNAL_ERROR').error });
  const initializeSettings = vi.fn().mockResolvedValue({ ok: true, data: {
    navigationDensity: 'comfortable', reduceMotion: false, appearance: 'dark',
    version: 1, updatedAt: '2026-11-12T01:00:00.000Z',
  } });
  const updateSettings = vi.fn().mockImplementation(async ({ draft, expectedVersion }) => ({
    ok: true, data: { ...draft, version: expectedVersion + 1, updatedAt: '2026-11-12T01:00:00.000Z' },
  }));
  Object.defineProperty(window, 'aether', { configurable: true, value: {
    getAppInfo, listAgents, getAgent, listAgentHistory, listModels, getSettings: initializeSettings,
    initializeSettings, updateSettings, listTools, listRuns, getRun, listApprovals, resolveApproval, findApprovalRun, startRun, cancelRun, startToolRun, resumeToolRun, resumeModelRun, ...overrides,
  } });
  return { getAppInfo, initializeSettings, updateSettings, listTools, ...overrides };
}
function nav(name: string) {
  return within(screen.getByRole('navigation', { name: 'Main navigation' })).getByRole('button', { name });
}

const deleteAgentFixture = {
  id: '00000000-0000-4000-8000-000000000010', version: 2, name: 'Release Candidate',
  description: 'Removal candidate', systemPrompt: 'private prompt',
  modelConfigId: '00000000-0000-4000-8000-000000000002',
  toolIds: [], policyId: '00000000-0000-4000-8000-000000000003',
  executionConfig: { maxIterations: 1, timeoutMs: 1000, maxToolCalls: 0 },
  memoryConfig: { mode: 'none' as const }, createdAt: '2026-11-12T01:00:00.000Z',
  updatedAt: '2026-11-12T02:00:00.000Z',
};

const createModelFixture = {
  id: '00000000-0000-4000-8000-000000000002', version: 1, name: 'Local Ollama',
  providerType: 'ollama' as const, baseUrl: 'http://127.0.0.1:11434', modelName: 'qwen2.5:3b',
  capabilities: { streaming: true, toolCalling: true }, credentialBound: false,
  createdAt: '2026-11-12T01:00:00.000Z', updatedAt: '2026-11-12T01:00:00.000Z',
};

const agentCreationFixture = {
  name: 'Code Reviewer', description: 'Reviews supplied code for correctness, security and maintainability.',
  systemPrompt: 'template prompt', modelConfigId: createModelFixture.id, toolIds: [],
  policyId: DEFAULT_AGENT_POLICY_ID,
  executionConfig: { maxIterations: 6, timeoutMs: 300000, maxToolCalls: 0 },
  memoryConfig: { mode: 'none' as const },
};

async function renderAgentForDeletion(options: {
  listResponses?: unknown[]; confirmed?: boolean; deleteResult?: unknown;
} = {}) {
  const listAgents = vi.fn();
  for (const response of options.listResponses ?? [{ ok: true, data: { items: [deleteAgentFixture] } }])
    listAgents.mockResolvedValueOnce(response);
  listAgents.mockResolvedValue({ ok: true, data: { items: [] } });
  const deleteAgent = vi.fn().mockResolvedValue(options.deleteResult ?? { ok: true, data: null });
  Object.defineProperty(window, 'aether', { configurable: true, value: {
    getAppInfo: vi.fn().mockResolvedValue({ ok: true, data: { name: 'Aether', version: '0.1.0' } }),
    listAgents, getAgent: vi.fn(),
    listAgentHistory: vi.fn().mockResolvedValue({ ok: true, data: { items: [] } }),
    deleteAgent,
  } });
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(options.confirmed ?? true);
  const user = userEvent.setup();
  render(<App />);
  await user.click(nav('Agents'));
  await screen.findByRole('heading', { name: deleteAgentFixture.name });
  await user.selectOptions(screen.getByLabelText('Agent to edit'), deleteAgentFixture.id);
  return { user, listAgents, deleteAgent, confirm };
}

describe('workspace prototype', () => {
  it('renders all seven pages, empty states and the current navigation', async () => {
    bridge();
    const user = userEvent.setup();
    render(<App />);
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Aether Agent Studio');
    expect(screen.getByRole('region', { name: 'No run history connected' })).toBeVisible();
    for (const [page, empty] of [
      ['Agents', 'Your agent library starts here'], ['Runs', 'No run records loaded'],
      ['Models', 'No model configurations loaded'], ['Tools', 'No tools registered'],
      ['Security', 'No pending approvals'],
    ]) {
      await user.click(nav(page));
      expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(page);
      expect(nav(page)).toHaveAttribute('aria-current', 'page');
      expect(screen.getByRole('region', { name: empty })).toBeVisible();
      expect(screen.getAllByRole('button').filter((item) => item.getAttribute('aria-current') === 'page')).toHaveLength(1);
    }
    await user.click(nav('Settings'));
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Settings');
    expect(await screen.findByText('0.1.0')).toBeVisible();
    await user.click(nav('Overview'));
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Aether Agent Studio');
  });

  it('describes implemented capabilities without claiming a connected runtime', async () => {
    bridge();
    const user = userEvent.setup();
    render(<App />);
    expect(screen.getByText('Runtime not connected')).toBeVisible();
    expect(screen.getByText(/Agents and model connections are stored locally/u)).toBeVisible();
    expect(screen.queryByText('Prototype · Not connected')).not.toBeInTheDocument();
    await user.click(nav('Security'));
    expect(screen.getByText('Local approval queue')).toBeVisible();
    expect(screen.getByText(/Policy, approval and audit services exist in the main process/u)).toBeVisible();
    expect(screen.queryByText('Policy engine not implemented')).not.toBeInTheDocument();
    await user.click(nav('Tools'));
    expect(screen.getByText(/internal registry and policy services/u)).toBeVisible();
  });

  it('grants workspace:read only through the explicit permission panel', async () => {
    const agent = { id: '00000000-0000-4000-8000-000000000971',
      version: 1, name: 'Metadata Agent', description: '', systemPrompt: 'read',
      modelConfigId: createModelFixture.id, toolIds: ['workspace.list'],
      policyId: DEFAULT_AGENT_POLICY_ID,
      executionConfig: { maxIterations: 2, timeoutMs: 1000, maxToolCalls: 2 },
      memoryConfig: { mode: 'none' as const },
      createdAt: '2026-11-17T00:00:00.000Z', updatedAt: '2026-11-17T00:00:00.000Z' };
    const view = { agentId: agent.id, grantVersion: 0, grants: [],
      effectivePermissions: [], stage: 1 };
    const listAgentPermissions = vi.fn().mockResolvedValue({ ok: true, data: view });
    const listAgentPermissionEvents = vi.fn().mockResolvedValue({ ok: true, data: [{
      id: '00000000-0000-4000-8000-000000000999', agentId: agent.id,
      permission: 'workspace:read', action: 'granted', actor: 'user',
      createdAt: '2026-11-17T00:00:00.000Z' }] });
    const setAgentPermission = vi.fn().mockResolvedValue({ ok: true, data: {
      ...view, grantVersion: 1, effectivePermissions: ['workspace:read'] } });
    bridge(undefined, {
      listAgents: vi.fn().mockResolvedValue({ ok: true, data: { items: [agent] } }),
      getToolStage: vi.fn().mockResolvedValue({ ok: true, data: { stage: 1 } }),
      listAgentPermissions, listAgentPermissionEvents, setAgentPermission,
      setToolStage: vi.fn().mockResolvedValue({ ok: true, data: { stage: 1 } }),
    });
    const user = userEvent.setup();
    render(<App />);
    await user.click(nav('Security'));
    expect(await screen.findByRole('heading', { name: 'Tool permissions' })).toBeVisible();
    await user.selectOptions(screen.getByLabelText('Agent'), agent.id);
    await waitFor(() => expect(listAgentPermissionEvents).toHaveBeenCalled());
    await screen.findByText('Recent permission events');
    await screen.findByLabelText(/Allow workspace:read/u);
    await user.click(screen.getByLabelText(/Allow workspace:read/u));
    await waitFor(() => expect(setAgentPermission).toHaveBeenCalledWith({
      agentId: agent.id, permission: 'workspace:read', granted: true,
      expectedGrantVersion: 0 }));
  });

it('shows pending approvals and resolves only through explicit buttons', async () => {
    const approval = { id: '00000000-0000-4000-8000-000000000901',
      requestId: '00000000-0000-4000-8000-000000000902', toolId: 'text.normalize',
      status: 'pending', createdAt: '2026-11-16T00:00:00.000Z',
      expiresAt: '2026-11-16T01:00:00.000Z' };
    const listApprovals = vi.fn().mockResolvedValue({ ok: true, data: [approval] });
    const resolveApproval = vi.fn().mockResolvedValue({ ok: true,
      data: { ...approval, status: 'approved' } });
    bridge(undefined, { listApprovals, resolveApproval });
    const user = userEvent.setup();
    render(<App />);
    await user.click(nav('Security'));
    expect(await screen.findByText('text.normalize')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Approve' }));
    expect(resolveApproval).toHaveBeenCalledWith({ id: approval.id, decision: 'approved' });
    await waitFor(() => expect(listApprovals).toHaveBeenCalledTimes(2));
  });

  it('resumes multiple linked approvals one at a time without claiming completion', async () => {
    const first = { id: '00000000-0000-4000-8000-000000000921',
      requestId: '00000000-0000-4000-8000-000000000931', toolId: 'gated.one',
      status: 'pending', createdAt: '2026-11-16T00:00:00.000Z',
      expiresAt: '2026-11-16T01:00:00.000Z' };
    const second = { id: '00000000-0000-4000-8000-000000000922',
      requestId: '00000000-0000-4000-8000-000000000932', toolId: 'gated.two',
      status: 'pending', createdAt: '2026-11-16T00:00:00.000Z',
      expiresAt: '2026-11-16T01:00:00.000Z' };
    const runId = '00000000-0000-4000-8000-000000000900';
    const firstRef = { approvalId: first.id, requestId: first.requestId,
      toolId: first.toolId, completed: false };
    const secondRef = { approvalId: second.id, requestId: second.requestId,
      toolId: second.toolId, completed: false };
    const listApprovals = vi.fn()
      .mockResolvedValueOnce({ ok: true, data: [first, second] })
      .mockResolvedValueOnce({ ok: true, data: [second] })
      .mockResolvedValue({ ok: true, data: [] });
    const resolveApproval = vi.fn().mockImplementation(async ({ id }) => ({
      ok: true, data: { ...(id === first.id ? first : second), status: 'approved' },
    }));
    const findApprovalRun = vi.fn()
      .mockResolvedValueOnce({ ok: true, data: { runId,
        approvals: [firstRef, secondRef] } })
      .mockResolvedValueOnce({ ok: true, data: { runId,
        approvals: [{ ...firstRef, completed: true }, secondRef] } })
      .mockResolvedValue({ ok: true, data: { runId,
        approvals: [{ ...firstRef, completed: true }, { ...secondRef, completed: true }] } });
    const resumeModelRun = vi.fn()
      .mockResolvedValueOnce({ ok: true, data: { run: { status: 'awaiting_approval' },
        events: [], outputText: null } })
      .mockResolvedValueOnce({ ok: true, data: { run: { status: 'succeeded' },
        events: [], outputText: 'done' } });
    bridge(undefined, { listApprovals, resolveApproval, findApprovalRun, resumeModelRun });
    const user = userEvent.setup();
    render(<App />);
    await user.click(nav('Security'));

    expect(await screen.findByText('gated.one')).toBeVisible();
    const firstItem = screen.getByText('gated.one').closest('li')!;
    await user.click(within(firstItem).getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(resumeModelRun).toHaveBeenCalledWith({
      runId, approvalId: first.id }));
    expect(await screen.findByRole('status'))
      .toHaveTextContent('1 more approval still required for this Run');
    expect(resumeModelRun).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('gated.two')).toBeVisible();

    const secondItem = screen.getByText('gated.two').closest('li')!;
    await user.click(within(secondItem).getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(resumeModelRun).toHaveBeenLastCalledWith({
      runId, approvalId: second.id }));
    expect(await screen.findByRole('status'))
      .toHaveTextContent('finished successfully');
  });

  it('fails a linked Run when its pending approval is denied', async () => {
    const approval = { id: '00000000-0000-4000-8000-000000000941',
      requestId: '00000000-0000-4000-8000-000000000942', toolId: 'gated.one',
      status: 'pending', createdAt: '2026-11-16T00:00:00.000Z',
      expiresAt: '2026-11-16T01:00:00.000Z' };
    const runId = '00000000-0000-4000-8000-000000000940';
    const listApprovals = vi.fn().mockResolvedValueOnce({ ok: true, data: [approval] })
      .mockResolvedValue({ ok: true, data: [] });
    const resolveApproval = vi.fn().mockResolvedValue({ ok: true,
      data: { ...approval, status: 'denied' } });
    const findApprovalRun = vi.fn().mockResolvedValue({ ok: true, data: { runId,
      approvals: [{ approvalId: approval.id, requestId: approval.requestId,
        toolId: approval.toolId, completed: false }] } });
    const resumeModelRun = vi.fn().mockResolvedValue({ ok: true, data: {
      run: { status: 'failed' }, events: [], outputText: null } });
    bridge(undefined, { listApprovals, resolveApproval, findApprovalRun, resumeModelRun });
    const user = userEvent.setup();
    render(<App />);
    await user.click(nav('Security'));

    expect(await screen.findByText('gated.one')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Deny' }));
    await waitFor(() => expect(resumeModelRun).toHaveBeenCalledWith({
      runId, approvalId: approval.id }));
    expect(await screen.findByRole('status'))
      .toHaveTextContent('Denial recorded. The Run failed.');
  });

  it('shows the reviewed built-in tool as read-only and offers no execution control', async () => {
    const listTools = vi.fn().mockResolvedValue({ ok: true, data: [{
      id: 'text.normalize', name: 'Normalize text',
      description: 'Trims and collapses whitespace in bounded text.',
      riskLevel: 'low', requiredPermissions: [], requiresApproval: false, enabled: true,
    }] });
    bridge(undefined, { listTools });
    const user = userEvent.setup();
    render(<App />);
    await user.click(nav('Tools'));

    expect(await screen.findByText('Normalize text')).toBeVisible();
    expect(screen.getByText('text.normalize')).toBeVisible();
    expect(screen.getByText(/Read-only catalog/u)).toBeVisible();
    expect(screen.queryByRole('button', { name: /Normalize text/u })).not.toBeInTheDocument();
    expect(listTools).toHaveBeenCalledOnce();
  });

  it('keeps unavailable business actions disabled', async () => {
    const { getAppInfo: ipc } = bridge();
    const user = userEvent.setup();
    render(<App />);
    for (const [page, action] of [['Tools', 'Register tool']]) {
      await user.click(nav(page));
      const button = screen.getByRole('button', { name: action });
      expect(button).toBeDisabled();
      expect(button).toHaveAccessibleDescription();
      await user.click(button);
      expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(page);
    }
    await user.click(nav('Agents'));
    expect(screen.getByRole('button', { name: 'New agent' })).toBeEnabled();
    await user.click(nav('Models'));
    const addModel = await screen.findByRole('button', { name: 'Add model' });
    await waitFor(() => expect(addModel).toBeEnabled());
    expect(addModel).toHaveAccessibleDescription();
    expect(ipc).toHaveBeenCalledTimes(1);
  });

  it('navigates with keyboard and transfers focus to the destination heading', async () => {
    bridge();
    const user = userEvent.setup();
    render(<App />);
    await user.tab();
    expect(screen.getByRole('link', { name: 'Skip to content' })).toHaveFocus();
    await user.tab();
    expect(nav('Overview')).toHaveFocus();
    await user.tab();
    expect(nav('Agents')).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(screen.getByRole('heading', { level: 1, name: 'Agents' })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole('button', { name: 'New agent' })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole('button', { name: 'Import draft' })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole('searchbox', { name: 'Search agents' })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole('button', { name: 'Explore Models' })).toHaveFocus();
    await user.keyboard(' ');
    expect(screen.getByRole('heading', { level: 1, name: 'Models' })).toHaveFocus();
  });

  it('persists interface preferences through the versioned settings bridge', async () => {
    bridge();
    const user = userEvent.setup();
    const { container } = render(<App />);
    await user.click(nav('Settings'));
    await user.selectOptions(screen.getByLabelText('Navigation density'), 'compact');
    await user.click(screen.getByLabelText('Reduce motion'));
    expect(container.firstChild).toHaveAttribute('data-density', 'compact');
    expect(container.firstChild).toHaveAttribute('data-reduce-motion', 'true');
    await user.click(nav('Agents'));
    await user.click(nav('Settings'));
    expect(screen.getByLabelText('Reduce motion')).toBeChecked();
    expect(window.aether?.initializeSettings).toHaveBeenCalled();
    expect(window.aether?.updateSettings).toHaveBeenLastCalledWith(expect.objectContaining({
      expectedVersion: 2,
      draft: expect.objectContaining({ navigationDensity: 'compact', reduceMotion: true }),
    }));
  });

  it('shows loading and recovers from a sanitized IPC failure', async () => {
    const { getAppInfo: ipc } = bridge(vi.fn().mockRejectedValueOnce(new Error('sensitive raw details'))
      .mockResolvedValueOnce({ ok: true, data: { name: 'Aether Agent Studio', version: '0.2.0' } }));
    const user = userEvent.setup();
    render(<App />);
    await user.click(nav('Settings'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Application details could not be loaded.');
    expect(screen.queryByText('sensitive raw details')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('0.2.0')).toBeVisible();
    expect(ipc).toHaveBeenCalledTimes(2);
  });

  it('shows the loading state while IPC is pending', async () => {
    bridge(vi.fn(() => new Promise(() => {})));
    render(<App />);
    await userEvent.setup().click(nav('Settings'));
    expect(screen.getByRole('status')).toHaveTextContent('Loading application details');
  });

  it('rejects malformed app information', async () => {
    bridge(vi.fn().mockResolvedValue({ ok: true, data: { name: '', version: 'x' } }));
    render(<App />);
    await userEvent.setup().click(nav('Settings'));
    expect(await screen.findByRole('alert')).toBeVisible();
  });

  it('handles browser preview without the desktop bridge', async () => {
    Object.defineProperty(window, 'aether', { configurable: true, value: undefined });
    render(<App />);
    await userEvent.setup().click(nav('Settings'));
    expect(screen.getByRole('region', { name: 'Desktop details unavailable' })).toBeVisible();
  });

  it('renders Agent data without prompts and explains the model prerequisite', async () => {
    const getAppInfo = vi.fn().mockResolvedValue({ ok: true, data: { name: 'Aether Agent Studio', version: '0.1.0' } });
    const listAgents = vi.fn().mockResolvedValue({
      ok: true, data: { items: [{
        id: '00000000-0000-4000-8000-000000000001', version: 2, name: 'Release Agent',
        description: 'Reviews releases', systemPrompt: 'private prompt',
        modelConfigId: '00000000-0000-4000-8000-000000000002',
        toolIds: [], policyId: '00000000-0000-4000-8000-000000000003',
        executionConfig: { maxIterations: 2, timeoutMs: 1000, maxToolCalls: 0 },
        memoryConfig: { mode: 'none' }, createdAt: '2026-11-12T01:00:00.000Z',
        updatedAt: '2026-11-12T02:00:00.000Z',
      }] },
    });
    Object.defineProperty(window, 'aether', { configurable: true, value: {
      getAppInfo, listAgents, getAgent: vi.fn(),
      listAgentHistory: vi.fn().mockResolvedValue({ ok: true, data: { items: [] } }),
      listModels: vi.fn().mockResolvedValue({ ok: true, data: { items: [] } }),
    } });
    const user = userEvent.setup();
    render(<App />);
    await user.click(nav('Agents'));
    expect(await screen.findByRole('heading', { name: 'Release Agent' })).toBeVisible();
    expect(screen.getByText('Reviews releases')).toBeVisible();
    expect(screen.queryByText('private prompt')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'New agent' }));
    expect(screen.getByText('Save a model configuration before creating an agent.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Create agent' })).toBeDisabled();
    expect(listAgents).toHaveBeenCalledWith({ limit: 20 });
  });

  it('creates an agent from a template with a saved model', async () => {
    const listModels = vi.fn().mockResolvedValue({ ok: true, data: { items: [createModelFixture] } });
    const createAgent = vi.fn().mockResolvedValue({ ok: true, data: {
      ...agentCreationFixture, id: '00000000-0000-4000-8000-000000000020',
      createdAt: '2026-11-14T01:30:00.000Z', updatedAt: '2026-11-14T01:30:00.000Z',
    } });
    bridge(undefined, { listModels, createAgent });
    const user = userEvent.setup();
    render(<App />);
    await user.click(nav('Agents'));
    await user.click(screen.getByRole('button', { name: 'New agent' }));
    await user.selectOptions(screen.getByLabelText('Template'), 'code-reviewer');
    expect(screen.getByLabelText('Name')).toHaveValue('Code Reviewer');
    expect((screen.getByLabelText('System prompt') as HTMLTextAreaElement).value).toContain('strict code reviewer');
    await user.selectOptions(screen.getByLabelText('Model'), createModelFixture.id);
    await user.click(screen.getByRole('button', { name: 'Create agent' }));
    await waitFor(() => expect(createAgent).toHaveBeenCalledTimes(1));
    expect(createAgent).toHaveBeenCalledWith({
      name: 'Code Reviewer',
      description: 'Reviews supplied code for correctness, security and maintainability.',
      systemPrompt: expect.stringContaining('strict code reviewer'),
      modelConfigId: createModelFixture.id,
      toolIds: [],
      policyId: DEFAULT_AGENT_POLICY_ID,
      executionConfig: { maxIterations: 6, timeoutMs: 300000, maxToolCalls: 0 },
      memoryConfig: { mode: 'none' },
    });
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Create agent' })).not.toBeInTheDocument());
  });

  it('keeps the creation form and reports a sanitized failure', async () => {
    const listModels = vi.fn().mockResolvedValue({ ok: true, data: { items: [createModelFixture] } });
    const createAgent = vi.fn().mockResolvedValue({ ok: false, error: failure('VALIDATION_ERROR').error });
    bridge(undefined, { listModels, createAgent });
    const user = userEvent.setup();
    render(<App />);
    await user.click(nav('Agents'));
    await user.click(screen.getByRole('button', { name: 'New agent' }));
    await user.selectOptions(screen.getByLabelText('Template'), 'project-assistant');
    await user.selectOptions(screen.getByLabelText('Model'), createModelFixture.id);
    await user.click(screen.getByRole('button', { name: 'Create agent' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Agent could not be created.');
    expect(screen.getByLabelText('Name')).toHaveValue('Project Assistant');
    expect(screen.getByRole('region', { name: 'Create agent' })).toBeVisible();
  });

  it('exports a portable draft without workspace references', async () => {
    const listAgents = vi.fn().mockResolvedValue({
      ok: true, data: { items: [deleteAgentFixture] },
    });
    bridge(undefined, { listAgents });
    const createObjectURL = vi.fn((blob: Blob) =>
      blob.type === 'application/json' ? 'blob:agent-draft' : 'blob:invalid');
    const revokeObjectURL = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createObjectURL });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revokeObjectURL });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const user = userEvent.setup();
    render(<App />);
    await user.click(nav('Agents'));
    await screen.findByRole('heading', { name: 'Release Candidate' });
    await user.click(screen.getByRole('button', { name: 'Export' }));
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    const blob = createObjectURL.mock.calls[0]?.[0];
    expect(blob).toBeInstanceOf(Blob);
    if (!blob) throw new Error('Blob was not created.');
    expect(blob.type).toBe('application/json');
    const json = await blob.text();
    expect(json).toContain('"schema": "aether.agent-draft/1"');
    expect(json).not.toContain(deleteAgentFixture.modelConfigId);
    expect(json).not.toContain(deleteAgentFixture.policyId);
    expect(click).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:agent-draft');
  });

  it('imports a draft, requires a model, and saves only after confirmation', async () => {
    const listModels = vi.fn().mockResolvedValue({ ok: true, data: { items: [createModelFixture] } });
    const createAgent = vi.fn().mockResolvedValue({ ok: true, data: {
      ...agentCreationFixture, id: '00000000-0000-4000-8000-000000000030',
      createdAt: '2026-11-14T02:00:00.000Z', updatedAt: '2026-11-14T02:00:00.000Z',
    } });
    bridge(undefined, { listModels, createAgent });
    const portable = serializeAgentDraft({
      ...agentCreationFixture,
      modelConfigId: createModelFixture.id,
      policyId: DEFAULT_AGENT_POLICY_ID,
    });
    const file = new File([portable], 'draft.json', { type: 'application/json' });
    const user = userEvent.setup();
    render(<App />);
    await user.click(nav('Agents'));
    await user.upload(screen.getByLabelText('Import agent draft file'), file);
    expect(await screen.findByText(
      'Imported draft. Choose a model and save to create a new agent.',
    )).toBeVisible();
    expect(screen.getByLabelText('Name')).toHaveValue('Code Reviewer');
    expect(screen.getByLabelText('Model')).toHaveValue('');
    expect(createAgent).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Create agent' })).toBeDisabled();
    await user.selectOptions(screen.getByLabelText('Model'), createModelFixture.id);
    await user.click(screen.getByRole('button', { name: 'Create agent' }));
    await waitFor(() => expect(createAgent).toHaveBeenCalledTimes(1));
    expect(createAgent).toHaveBeenCalledWith(expect.objectContaining({
      name: 'Code Reviewer',
      modelConfigId: createModelFixture.id,
      policyId: DEFAULT_AGENT_POLICY_ID,
      toolIds: [],
    }));
  });

  it('rejects an invalid or oversized imported draft without opening the form', async () => {
    bridge();
    const user = userEvent.setup();
    render(<App />);
    await user.click(nav('Agents'));
    const input = screen.getByLabelText('Import agent draft file');
    await user.upload(input, new File(['{"schema":"aether.agent-draft/1"}'], 'bad.json',
      { type: 'application/json' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The draft is not a valid agent draft.');
    expect(screen.queryByRole('region', { name: 'Create agent' })).not.toBeInTheDocument();
    await user.upload(input, new File(['x'.repeat(65537)], 'large.json', { type: 'application/json' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Draft exceeds the 64 KiB import limit.');
    expect(screen.queryByRole('region', { name: 'Create agent' })).not.toBeInTheDocument();
  });

  it('generates a draft through one bounded call and saves only after confirmation', async () => {
    const listModels = vi.fn().mockResolvedValue({ ok: true, data: { items: [createModelFixture] } });
    const generated = {
      name: 'Security Reviewer',
      description: 'Reviews pull requests for security risks.',
      systemPrompt: 'Review the supplied diff and summarize security risks.',
      executionConfig: { maxIterations: 4, timeoutMs: 60000, maxToolCalls: 0 },
      memoryConfig: { mode: 'none' },
    };
    const invokeModel = vi.fn().mockResolvedValue({ ok: true, data: {
      providerType: 'ollama', modelName: 'qwen2.5:3b', text: JSON.stringify(generated),
      truncated: false, latencyMs: 20, completedAt: '2026-11-14T02:00:00.000Z',
    } });
    const createAgent = vi.fn().mockResolvedValue({ ok: true, data: {
      ...agentCreationFixture, id: '00000000-0000-4000-8000-000000000040',
      createdAt: '2026-11-14T02:00:00.000Z', updatedAt: '2026-11-14T02:00:00.000Z',
    } });
    bridge(undefined, { listModels, invokeModel, createAgent });
    const user = userEvent.setup();
    render(<App />);
    await user.click(nav('Agents'));
    await user.click(screen.getByRole('button', { name: 'New agent' }));
    await user.selectOptions(screen.getByLabelText('Model'), createModelFixture.id);
    const description = screen.getByLabelText('Describe the agent for generation');
    expect(description).toHaveAttribute('maxlength', '2000');
    await user.type(description, 'Review pull requests for security risks.');
    await user.click(screen.getByRole('button', { name: 'Generate draft' }));
    expect(await screen.findByText(
      'Generated draft applied. Review the fields and save to create it.',
    )).toBeVisible();
    expect(screen.getByLabelText('Name')).toHaveValue('Security Reviewer');
    expect(createAgent).not.toHaveBeenCalled();
    const request = invokeModel.mock.calls[0]?.[0] as unknown as {
      modelConfigId: string; prompt: string;
    };
    expect(request.modelConfigId).toBe(createModelFixture.id);
    expect(request.prompt).toContain('Review pull requests for security risks.');
    expect(request.prompt.length).toBeLessThanOrEqual(4096);
    await user.click(screen.getByRole('button', { name: 'Create agent' }));
    await waitFor(() => expect(createAgent).toHaveBeenCalledWith(expect.objectContaining({
      name: 'Security Reviewer',
      systemPrompt: 'Review the supplied diff and summarize security risks.',
      modelConfigId: createModelFixture.id,
      policyId: DEFAULT_AGENT_POLICY_ID,
      toolIds: [],
    })));
  });

  it('rejects invalid, truncated and failed generation without keeping a draft', async () => {
    const listModels = vi.fn().mockResolvedValue({ ok: true, data: { items: [createModelFixture] } });
    const invokeModel = vi.fn()
      .mockResolvedValueOnce({ ok: true, data: {
        providerType: 'ollama', modelName: 'qwen2.5:3b', text: 'not json', truncated: false,
        latencyMs: 10, completedAt: '2026-11-14T02:00:00.000Z',
      } })
      .mockResolvedValueOnce({ ok: true, data: {
        providerType: 'ollama', modelName: 'qwen2.5:3b', text: '{"name":"x"}', truncated: true,
        latencyMs: 10, completedAt: '2026-11-14T02:00:00.000Z',
      } })
      .mockResolvedValueOnce(failure('PROVIDER_RESPONSE_INVALID'));
    bridge(undefined, { listModels, invokeModel });
    const user = userEvent.setup();
    render(<App />);
    await user.click(nav('Agents'));
    await user.click(screen.getByRole('button', { name: 'New agent' }));
    await user.selectOptions(screen.getByLabelText('Model'), createModelFixture.id);
    await user.type(screen.getByLabelText('Describe the agent for generation'), 'Review code.');
    const generate = screen.getByRole('button', { name: 'Generate draft' });
    await user.click(generate);
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(
      'The model did not return a valid agent draft.',
    ));
    await user.click(generate);
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(
      'The model response was truncated.',
    ));
    await user.click(generate);
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Draft generation failed.'));
    expect(screen.getByLabelText('Name')).toHaveValue('');
    expect(screen.getByLabelText('Describe the agent for generation')).toHaveValue('Review code.');
  });

  it('cancels an in-flight generation and ignores its late response', async () => {
    const listModels = vi.fn().mockResolvedValue({ ok: true, data: { items: [createModelFixture] } });
    let settle!: (value: unknown) => void;
    const invokeModel = vi.fn(() => new Promise((resolve) => { settle = resolve; }));
    const cancelModelInvocation = vi.fn().mockResolvedValue({ ok: true, data: null });
    bridge(undefined, { listModels, invokeModel, cancelModelInvocation });
    const user = userEvent.setup();
    render(<App />);
    await user.click(nav('Agents'));
    await user.click(screen.getByRole('button', { name: 'New agent' }));
    await user.selectOptions(screen.getByLabelText('Model'), createModelFixture.id);
    await user.type(screen.getByLabelText('Describe the agent for generation'), 'Review code.');
    await user.click(screen.getByRole('button', { name: 'Generate draft' }));
    await user.click(await screen.findByRole('button', { name: 'Cancel generation' }));
    expect(cancelModelInvocation).toHaveBeenCalledWith({ modelConfigId: createModelFixture.id });
    expect(screen.getByText(/Generation cancelled\./u)).toBeVisible();
    settle({ ok: true, data: {
      providerType: 'ollama', modelName: 'qwen2.5:3b',
      text: JSON.stringify({
        name: 'Late Draft', description: '', systemPrompt: 'Late.',
        executionConfig: { maxIterations: 1, timeoutMs: 1000, maxToolCalls: 0 },
        memoryConfig: { mode: 'none' },
      }),
      truncated: false, latencyMs: 10, completedAt: '2026-11-14T02:00:00.000Z',
    } });
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Cancel generation' }))
      .not.toBeInTheDocument());
    expect(screen.getByLabelText('Name')).toHaveValue('');
  });

  it('sends bounded search text and resets the cursor when the query changes', async () => {
    const listAgents = vi.fn().mockResolvedValue({
      ok: true, data: { items: [], nextAfterId: '00000000-0000-4000-8000-000000000001' },
    });
    Object.defineProperty(window, 'aether', { configurable: true, value: {
      getAppInfo: vi.fn().mockResolvedValue({ ok: true, data: { name: 'Aether', version: '0.1.0' } }),
      listAgents, getAgent: vi.fn(),
    } });
    const user = userEvent.setup();
    render(<App />);
    await user.click(nav('Agents'));
    const search = screen.getByRole('searchbox', { name: 'Search agents' });
    await user.type(search, 'alpha');
    expect(await screen.findByRole('button', { name: 'Next page' })).toBeVisible();
    expect(listAgents).toHaveBeenLastCalledWith({ limit: 20, query: 'alpha' });
    await user.click(screen.getByRole('button', { name: 'Next page' }));
    expect(listAgents).toHaveBeenLastCalledWith({
      limit: 20, query: 'alpha', afterId: '00000000-0000-4000-8000-000000000001',
    });
    await user.clear(search);
    expect(listAgents).toHaveBeenLastCalledWith({ limit: 20 });
  });

  it('loads version history only after an explicit read action', async () => {
    const history = vi.fn().mockResolvedValue({
      ok: true, data: { items: [{
        agentId: '00000000-0000-4000-8000-000000000001', version: 1,
        definition: {
          id: '00000000-0000-4000-8000-000000000001', version: 1, name: 'History Agent',
          description: '', systemPrompt: 'private', modelConfigId: '00000000-0000-4000-8000-000000000002',
          toolIds: [], policyId: '00000000-0000-4000-8000-000000000003',
          executionConfig: { maxIterations: 1, timeoutMs: 1000, maxToolCalls: 0 },
          memoryConfig: { mode: 'none' }, createdAt: '2026-11-12T01:00:00.000Z',
          updatedAt: '2026-11-12T01:00:00.000Z',
        },
      }] },
    });
    const listAgents = vi.fn().mockResolvedValue({ ok: true, data: { items: [{
      id: '00000000-0000-4000-8000-000000000001', version: 1, name: 'History Agent',
      description: 'Saved', systemPrompt: 'private', modelConfigId: '00000000-0000-4000-8000-000000000002',
      toolIds: [], policyId: '00000000-0000-4000-8000-000000000003',
      executionConfig: { maxIterations: 1, timeoutMs: 1000, maxToolCalls: 0 },
      memoryConfig: { mode: 'none' }, createdAt: '2026-11-12T01:00:00.000Z',
      updatedAt: '2026-11-12T01:00:00.000Z',
    }] } });
    Object.defineProperty(window, 'aether', { configurable: true, value: {
      getAppInfo: vi.fn().mockResolvedValue({ ok: true, data: { name: 'Aether', version: '0.1.0' } }),
      listAgents, getAgent: vi.fn(), listAgentHistory: history,
    } });
    const user = userEvent.setup();
    render(<App />);
    await user.click(nav('Agents'));
    await user.click(await screen.findByRole('button', { name: 'View history' }));
    expect(await screen.findByRole('heading', { name: 'Version history' })).toBeVisible();
    expect(screen.getByText('Version 1')).toBeVisible();
    expect(screen.queryByText('private')).not.toBeInTheDocument();
    expect(history).toHaveBeenCalledWith({
      agentId: '00000000-0000-4000-8000-000000000001', limit: 20,
    });
  });

  it('requests the next bounded history page from the returned version cursor', async () => {
    const history = vi.fn()
      .mockResolvedValueOnce({ ok: true, data: {
        items: [], nextAfterVersion: 20,
      } })
      .mockResolvedValueOnce({ ok: true, data: { items: [] } });
    const agent = {
      id: '00000000-0000-4000-8000-000000000001', version: 1, name: 'Paged Agent',
      description: '', systemPrompt: 'private', modelConfigId: '00000000-0000-4000-8000-000000000002',
      toolIds: [], policyId: '00000000-0000-4000-8000-000000000003',
      executionConfig: { maxIterations: 1, timeoutMs: 1000, maxToolCalls: 0 },
      memoryConfig: { mode: 'none' }, createdAt: '2026-11-12T01:00:00.000Z',
      updatedAt: '2026-11-12T01:00:00.000Z',
    };
    Object.defineProperty(window, 'aether', { configurable: true, value: {
      getAppInfo: vi.fn().mockResolvedValue({ ok: true, data: { name: 'Aether', version: '0.1.0' } }),
      listAgents: vi.fn().mockResolvedValue({ ok: true, data: { items: [agent] } }),
      getAgent: vi.fn(), listAgentHistory: history,
    } });
    const user = userEvent.setup();
    render(<App />);
    await user.click(nav('Agents'));
    await user.click(await screen.findByRole('button', { name: 'View history' }));
    await user.click(await screen.findByRole('button', { name: 'Next history page' }));
    expect(history).toHaveBeenLastCalledWith({
      agentId: agent.id, limit: 20, afterVersion: 20,
    });
  });

  it('deletes an Agent only after confirmation and refreshes the list', async () => {
    const { user, listAgents, deleteAgent, confirm } = await renderAgentForDeletion({
      listResponses: [
        { ok: true, data: { items: [deleteAgentFixture] } },
        { ok: true, data: { items: [] } },
      ],
    });
    expect(screen.getByText(/Agents store configuration only\./u)).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Delete agent' }));
    expect(confirm).toHaveBeenCalledWith(
      'Delete Release Candidate? This removes its saved history.',
    );
    expect(deleteAgent).toHaveBeenCalledExactlyOnceWith({
      id: deleteAgentFixture.id, expectedVersion: deleteAgentFixture.version,
    });
    expect(await screen.findByRole('region', { name: 'Your agent library starts here' })).toBeVisible();
    expect(listAgents).toHaveBeenCalledTimes(2);
  });

  it('keeps the Agent unchanged when deletion is cancelled', async () => {
    const { user, listAgents, deleteAgent, confirm } = await renderAgentForDeletion({ confirmed: false });
    await user.click(screen.getByRole('button', { name: 'Delete agent' }));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(deleteAgent).not.toHaveBeenCalled();
    expect(listAgents).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Delete agent' })).toBeVisible();
  });

  it('shows a safe error and keeps the editor when deletion fails', async () => {
    const { user, listAgents, deleteAgent } = await renderAgentForDeletion({
      deleteResult: failure('CONFLICT'),
    });
    await user.click(screen.getByRole('button', { name: 'Delete agent' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Agent changes could not be saved.');
    expect(deleteAgent).toHaveBeenCalledExactlyOnceWith({
      id: deleteAgentFixture.id, expectedVersion: deleteAgentFixture.version,
    });
    expect(listAgents).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Delete agent' })).toBeVisible();
  });

  it.each(errorCodeSchema.options)('shows a safe error and retries after %s', async (code) => {
    const { getAppInfo: ipc } = bridge(vi.fn().mockResolvedValueOnce(failure(code))
      .mockResolvedValueOnce({ ok: true, data: { name: 'Aether Agent Studio', version: '0.3.0' } }));
    const user = userEvent.setup();
    render(<App />);
    await user.click(nav('Settings'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Application details could not be loaded.');
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('0.3.0')).toBeVisible();
    expect(ipc).toHaveBeenCalledTimes(2);
  });

  it('rejects a forged public error containing internal details', async () => {
    const sensitive = 'C:\\private\\database.sqlite sk-sensitive-test-token';
    bridge(vi.fn().mockResolvedValue({ ok: false, error: { code: 'INTERNAL_ERROR', message: sensitive } }));
    render(<App />);
    await userEvent.setup().click(nav('Settings'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Application details could not be loaded.');
    expect(screen.queryByText(sensitive)).not.toBeInTheDocument();
  });
});

const modelFixture = {
  id: '00000000-0000-4000-8000-000000000020', version: 1, name: 'Connection Candidate',
  providerType: 'openai-compatible' as const, baseUrl: 'https://api.example.com/v1',
  modelName: 'test-model', capabilities: { streaming: false, toolCalling: false },
  createdAt: '2026-11-12T01:00:00.000Z', updatedAt: '2026-11-12T01:00:00.000Z',
  credentialBound: false,
};

function modelBridge(testProviderConnection: ReturnType<typeof vi.fn>, overrides: {
  listModels?: ReturnType<typeof vi.fn>;
  cancelProviderConnection?: ReturnType<typeof vi.fn>;
  createModel?: ReturnType<typeof vi.fn>;
  updateModel?: ReturnType<typeof vi.fn>;
  deleteModel?: ReturnType<typeof vi.fn>;
  saveModelCredential?: ReturnType<typeof vi.fn>;
  deleteModelCredential?: ReturnType<typeof vi.fn>;
  invokeModel?: ReturnType<typeof vi.fn>;
  cancelModelInvocation?: ReturnType<typeof vi.fn>;
} = {}) {
  const settings = {
    navigationDensity: 'comfortable' as const, reduceMotion: false, appearance: 'dark' as const,
    version: 1, updatedAt: '2026-11-12T01:00:00.000Z',
  };
  const listModels = overrides.listModels
    ?? vi.fn().mockResolvedValue({ ok: true, data: { items: [modelFixture] } });
  const cancelProviderConnection = overrides.cancelProviderConnection
    ?? vi.fn().mockResolvedValue({ ok: true, data: null });
  const createModel = overrides.createModel
    ?? vi.fn().mockResolvedValue({ ok: true, data: modelFixture });
  const updateModel = overrides.updateModel
    ?? vi.fn().mockResolvedValue({ ok: true, data: modelFixture });
  const deleteModel = overrides.deleteModel
    ?? vi.fn().mockResolvedValue({ ok: true, data: { id: modelFixture.id } });
  const saveModelCredential = overrides.saveModelCredential
    ?? vi.fn().mockResolvedValue({ ok: true, data: {
      model: { ...modelFixture, version: 2, credentialBound: true }, credentialBound: true,
    } });
  const deleteModelCredential = overrides.deleteModelCredential
    ?? vi.fn().mockResolvedValue({ ok: true, data: {
      model: { ...modelFixture, version: 3, credentialBound: false }, credentialBound: false,
    } });
  const invokeModel = overrides.invokeModel
    ?? vi.fn().mockResolvedValue({ ok: true, data: {
      providerType: 'openai-compatible', modelName: 'test-model', text: 'AETHER_OK',
      truncated: false, latencyMs: 12, completedAt: '2026-11-13T01:00:00.000Z',
    } });
  const cancelModelInvocation = overrides.cancelModelInvocation
    ?? vi.fn().mockResolvedValue({ ok: true, data: null });
  Object.defineProperty(window, 'aether', { configurable: true, value: {
    getAppInfo: vi.fn().mockResolvedValue({ ok: true, data: { name: 'Aether', version: '0.1.0' } }),
    listAgents: vi.fn().mockResolvedValue({ ok: true, data: { items: [] } }),
    getAgent: vi.fn(),
    listAgentHistory: vi.fn().mockResolvedValue({ ok: true, data: { items: [] } }),
    listModels,
    getSettings: vi.fn().mockResolvedValue({ ok: true, data: settings }),
    initializeSettings: vi.fn().mockResolvedValue({ ok: true, data: settings }),
    updateSettings: vi.fn(),
    testProviderConnection, cancelProviderConnection, createModel, updateModel, deleteModel,
    saveModelCredential, deleteModelCredential, invokeModel, cancelModelInvocation,
  } });
  return {
    listModels, createModel, updateModel, deleteModel,
    saveModelCredential, deleteModelCredential, invokeModel, cancelModelInvocation,
  };
}

describe('model connection test UI', () => {
  it('tests only the saved model id and shows the fixed success projection', async () => {
    const testProviderConnection = vi.fn().mockResolvedValue({ ok: true, data: {
      providerType: 'openai-compatible', modelName: 'test-model', latencyMs: 12,
      checkedAt: '2026-11-12T01:00:00.000Z',
    } });
    const { listModels } = modelBridge(testProviderConnection);
    const user = userEvent.setup();
    render(<App />);
    await user.click(nav('Models'));
    expect(await screen.findByRole('heading', { name: 'Connection Candidate' })).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Test connection' }));
    expect(await screen.findByText(/Connected in 12 ms/)).toBeVisible();
    expect(testProviderConnection).toHaveBeenCalledExactlyOnceWith({
      modelConfigId: modelFixture.id,
    });
    expect(JSON.stringify(testProviderConnection.mock.calls)).not.toContain(modelFixture.baseUrl);
    expect(listModels).toHaveBeenCalledTimes(1);
  });

  it('shows credential state without exposing a reference or secret', async () => {
    const listModels = vi.fn().mockResolvedValue({
      ok: true, data: { items: [{ ...modelFixture, credentialBound: true }] },
    });
    modelBridge(vi.fn(), { listModels });
    const user = userEvent.setup();
    render(<App />);
    await user.click(nav('Models'));
    expect(await screen.findByText('Credential saved')).toBeVisible();
    expect(screen.queryByText(/credential:/)).not.toBeInTheDocument();
  });

  it('shows a fixed provider error without rendering raw details', async () => {
    const testProviderConnection = vi.fn()
      .mockResolvedValue(failure('PROVIDER_TIMEOUT'));
    modelBridge(testProviderConnection);
    const user = userEvent.setup();
    render(<App />);
    await user.click(nav('Models'));
    await user.click(await screen.findByRole('button', { name: 'Test connection' }));
    expect(await screen.findByRole('alert'))
      .toHaveTextContent('The model provider did not respond in time.');
    expect(screen.queryByText(/secret|stack/i)).not.toBeInTheDocument();
  });

  it('cancels an in-flight test through the model id and settles as cancelled', async () => {
    let resolveTest: ((value: unknown) => void) | undefined;
    const testProviderConnection = vi.fn(() => new Promise((resolve) => {
      resolveTest = resolve;
    }));
    const cancelProviderConnection = vi.fn().mockResolvedValue({ ok: true, data: null });
    modelBridge(testProviderConnection, { cancelProviderConnection });
    const user = userEvent.setup();
    render(<App />);
    await user.click(nav('Models'));
    await user.click(await screen.findByRole('button', { name: 'Test connection' }));
    await user.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(cancelProviderConnection).toHaveBeenCalledExactlyOnceWith({
      modelConfigId: modelFixture.id,
    });
    resolveTest?.(failure('PROVIDER_CANCELLED'));
    expect(await screen.findByText('Connection test cancelled.')).toBeVisible();
  });

  it('creates a strict model draft and refreshes the saved list', async () => {
    const createModel = vi.fn().mockResolvedValue({ ok: true, data: {
      ...modelFixture, id: '00000000-0000-4000-8000-000000000021', name: 'New candidate',
    } });
    const { listModels } = modelBridge(vi.fn(), { createModel });
    const user = userEvent.setup();
    render(<App />);
    await user.click(nav('Models'));
    await screen.findByRole('heading', { name: 'Connection Candidate' });
    await user.click(screen.getByRole('button', { name: 'Add model' }));
    const form = await screen.findByRole('region', { name: 'Add model' });
    await user.type(within(form).getByLabelText('Name'), 'New candidate');
    await user.type(within(form).getByLabelText('Endpoint URL'), 'https://api.example.com/v1');
    await user.type(within(form).getByLabelText('Model name'), 'new-model');
    await user.click(within(form).getByRole('button', { name: 'Create model' }));
    await waitFor(() => expect(listModels).toHaveBeenCalledTimes(2));
    expect(createModel).toHaveBeenCalledExactlyOnceWith({
      name: 'New candidate', providerType: 'openai-compatible',
      baseUrl: 'https://api.example.com/v1', modelName: 'new-model',
      capabilities: { streaming: true, toolCalling: false },
    });
    expect(screen.queryByRole('region', { name: 'Add model' })).not.toBeInTheDocument();
  });

  it('updates a model with its expected version and closes the editor', async () => {
    const updateModel = vi.fn().mockResolvedValue({ ok: true, data: {
      ...modelFixture, version: 2, name: 'Renamed candidate',
    } });
    const { listModels } = modelBridge(vi.fn(), { updateModel });
    const user = userEvent.setup();
    render(<App />);
    await user.click(nav('Models'));
    await user.click(await screen.findByRole('button', { name: 'Edit' }));
    const form = await screen.findByRole('region', { name: 'Edit model' });
    const name = within(form).getByLabelText('Name');
    await user.clear(name);
    await user.type(name, 'Renamed candidate');
    await user.click(within(form).getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(listModels).toHaveBeenCalledTimes(2));
    expect(updateModel).toHaveBeenCalledExactlyOnceWith({
      id: modelFixture.id, expectedVersion: 1,
      draft: {
        name: 'Renamed candidate', providerType: 'openai-compatible',
        baseUrl: modelFixture.baseUrl, modelName: modelFixture.modelName,
        capabilities: { ...modelFixture.capabilities },
      },
    });
    expect(screen.queryByRole('region', { name: 'Edit model' })).not.toBeInTheDocument();
  });

  it('deletes only after confirmation and sends the expected version', async () => {
    const deleteModel = vi.fn().mockResolvedValue({ ok: true, data: { id: modelFixture.id } });
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    const { listModels } = modelBridge(vi.fn(), { deleteModel });
    const user = userEvent.setup();
    render(<App />);
    await user.click(nav('Models'));
    await user.click(await screen.findByRole('button', { name: 'Delete' }));
    expect(confirm).toHaveBeenCalledExactlyOnceWith(
      'Delete Connection Candidate? This removes the saved model configuration.',
    );
    await waitFor(() => expect(listModels).toHaveBeenCalledTimes(2));
    expect(deleteModel).toHaveBeenCalledExactlyOnceWith({
      id: modelFixture.id, expectedVersion: 1,
    });
  });

  it('saves a credential with the model version and clears the input on success', async () => {
    const saveModelCredential = vi.fn().mockResolvedValue({ ok: true, data: {
      model: { ...modelFixture, version: 2 }, credentialBound: true,
    } });
    const { listModels } = modelBridge(vi.fn(), { saveModelCredential });
    const user = userEvent.setup();
    render(<App />);
    await user.click(nav('Models'));
    await user.click(await screen.findByRole('button', { name: 'Credential' }));
    const form = await screen.findByRole('region', { name: 'Model credential' });
    await user.type(within(form).getByLabelText('API credential'), 'sk-test-renderer-value');
    await user.click(within(form).getByRole('button', { name: 'Save credential' }));
    await waitFor(() => expect(listModels).toHaveBeenCalledTimes(2));
    expect(saveModelCredential).toHaveBeenCalledExactlyOnceWith({
      id: modelFixture.id, expectedVersion: 1, secret: 'sk-test-renderer-value',
    });
    expect(screen.queryByRole('region', { name: 'Model credential' })).not.toBeInTheDocument();
    expect(await screen.findByText('Credential saved. It is not displayed after saving.')).toBeVisible();
    expect(screen.queryByDisplayValue('sk-test-renderer-value')).not.toBeInTheDocument();
  });

  it('removes a credential only after confirmation', async () => {
    const deleteModelCredential = vi.fn().mockResolvedValue({ ok: true, data: {
      model: { ...modelFixture, version: 2 }, credentialBound: false,
    } });
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    const { listModels } = modelBridge(vi.fn(), { deleteModelCredential });
    const user = userEvent.setup();
    render(<App />);
    await user.click(nav('Models'));
    await user.click(await screen.findByRole('button', { name: 'Credential' }));
    const form = await screen.findByRole('region', { name: 'Model credential' });
    await user.click(within(form).getByRole('button', { name: 'Remove credential' }));
    expect(confirm).toHaveBeenCalledExactlyOnceWith(
      'Remove the saved credential for Connection Candidate?',
    );
    await waitFor(() => expect(listModels).toHaveBeenCalledTimes(2));
    expect(deleteModelCredential).toHaveBeenCalledExactlyOnceWith({
      id: modelFixture.id, expectedVersion: 1,
    });
    expect(await screen.findByText('Credential removed.')).toBeVisible();
  });

  it('runs one saved-model prompt and renders only the bounded response', async () => {
    const invokeModel = vi.fn().mockResolvedValue({ ok: true, data: {
      providerType: 'openai-compatible', modelName: 'test-model', text: 'AETHER_OK',
      truncated: false, latencyMs: 12, completedAt: '2026-11-13T01:00:00.000Z',
    } });
    modelBridge(vi.fn(), { invokeModel });
    const user = userEvent.setup();
    render(<App />);
    await user.click(nav('Models'));
    await user.click(await screen.findByRole('button', {
      name: 'Run prompt with Connection Candidate',
    }));
    const panel = await screen.findByRole('region', {
      name: 'Model prompt for Connection Candidate',
    });
    const prompt = within(panel).getByLabelText('Test prompt');
    expect(prompt).toHaveAttribute('maxlength', '4096');
    await user.type(prompt, 'Reply with AETHER_OK.');
    await user.click(within(panel).getByRole('button', { name: 'Run prompt' }));
    expect(await screen.findByLabelText('Model response')).toHaveTextContent('AETHER_OK');
    expect(invokeModel).toHaveBeenCalledExactlyOnceWith({
      modelConfigId: modelFixture.id, prompt: 'Reply with AETHER_OK.',
    });
    expect(screen.getByText(/Responded in 12 ms/)).toBeVisible();
  });

  it('shows a fixed invocation error and keeps the prompt for correction', async () => {
    const invokeModel = vi.fn().mockResolvedValue(failure('PROVIDER_RESPONSE_INVALID'));
    modelBridge(vi.fn(), { invokeModel });
    const user = userEvent.setup();
    render(<App />);
    await user.click(nav('Models'));
    await user.click(await screen.findByRole('button', {
      name: 'Run prompt with Connection Candidate',
    }));
    const panel = await screen.findByRole('region', {
      name: 'Model prompt for Connection Candidate',
    });
    await user.type(within(panel).getByLabelText('Test prompt'), 'Keep this prompt');
    await user.click(within(panel).getByRole('button', { name: 'Run prompt' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The model provider returned an invalid response.',
    );
    expect(within(panel).getByLabelText('Test prompt')).toHaveValue('Keep this prompt');
    expect(screen.queryByLabelText('Model response')).not.toBeInTheDocument();
  });

  it('cancels a running invocation through the saved model id', async () => {
    let settle: ((value: unknown) => void) | undefined;
    const invokeModel = vi.fn(() => new Promise((resolve) => { settle = resolve; }));
    const cancelModelInvocation = vi.fn().mockResolvedValue({ ok: true, data: null });
    modelBridge(vi.fn(), { invokeModel, cancelModelInvocation });
    const user = userEvent.setup();
    render(<App />);
    await user.click(nav('Models'));
    await user.click(await screen.findByRole('button', {
      name: 'Run prompt with Connection Candidate',
    }));
    const panel = await screen.findByRole('region', {
      name: 'Model prompt for Connection Candidate',
    });
    await user.type(within(panel).getByLabelText('Test prompt'), 'Wait for cancellation');
    await user.click(within(panel).getByRole('button', { name: 'Run prompt' }));
    const cancel = await within(panel).findByRole('button', { name: 'Cancel' });
    expect(screen.getByRole('button', { name: 'Add model' })).toBeDisabled();
    await user.click(cancel);
    expect(cancelModelInvocation).toHaveBeenCalledExactlyOnceWith({
      modelConfigId: modelFixture.id,
    });
    settle?.({ ok: false, error: failure('PROVIDER_CANCELLED').error });
    expect(await screen.findByText('Model invocation cancelled.')).toBeVisible();
  });

  it('shows a fixed credential error and keeps the form for correction', async () => {
    const saveModelCredential = vi.fn().mockResolvedValue(failure('CREDENTIAL_UNAVAILABLE'));
    modelBridge(vi.fn(), { saveModelCredential });
    const user = userEvent.setup();
    render(<App />);
    await user.click(nav('Models'));
    await user.click(await screen.findByRole('button', { name: 'Credential' }));
    const form = await screen.findByRole('region', { name: 'Model credential' });
    await user.type(within(form).getByLabelText('API credential'), 'sk-test-renderer-value');
    await user.click(within(form).getByRole('button', { name: 'Save credential' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The model credential is unavailable.');
    expect(screen.queryByText(/sk-test-renderer-value/)).not.toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Model credential' })).toBeVisible();
  });
});
