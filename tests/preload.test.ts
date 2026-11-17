import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { build } from 'vite';
import type { AetherAPI } from '../src/shared/ipc';
import { errorCodeSchema, failure } from '../src/shared/result';

let output: string;
let directory: string;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'aether-preload-test-'));
  await build({
    configFile: resolve('vite.preload.config.ts'),
    logLevel: 'silent',
    build: { outDir: directory, emptyOutDir: false },
  });
  output = await readFile(join(directory, 'preload.cjs'), 'utf8');
}, 30000);

afterAll(async () => {
  // Only remove the temporary directory created by this test.
  if (directory) await rm(directory, { recursive: true, force: true });
});

function execute(payload: unknown, rejected = false) {
  let exposed: AetherAPI | undefined;
  const invoke = rejected ? vi.fn().mockRejectedValue(payload) : vi.fn().mockResolvedValue(payload);
  const expose = vi.fn((name: string, api: AetherAPI) => {
    expect(name).toBe('aether');
    exposed = api;
  });
  const require = vi.fn((id: string) => {
    if (id !== 'electron') throw new Error(`Forbidden sandbox import: ${id}`);
    return { contextBridge: { exposeInMainWorld: expose }, ipcRenderer: { invoke } };
  });
  // The shared endpoint policy uses the web-standard URL constructor.
  runInNewContext(output, { require, URL });
  return { api: exposed!, invoke, expose, require };
}

describe('sandbox preload bundle', () => {
  it('runs as a self-contained classic script using only the Electron require', async () => {
    const payload = { ok: true, data: { name: 'Aether Agent Studio', version: '0.1.0' } };
    const { api, invoke, expose, require } = execute(payload);
    expect(Object.keys(api)).toEqual(['getAppInfo', 'listAgents', 'getAgent', 'listAgentHistory', 'createAgent', 'updateAgent', 'deleteAgent', 'listModels', 'createModel', 'updateModel', 'deleteModel', 'saveModelCredential', 'deleteModelCredential', 'getSettings', 'initializeSettings', 'updateSettings', 'testProviderConnection', 'cancelProviderConnection', 'invokeModel', 'cancelModelInvocation', 'listTools', 'executeTool', 'cancelTool', 'listRuns', 'getRun', 'listApprovals', 'resolveApproval', 'findApprovalRun', 'startRun', 'cancelRun', 'startToolRun', 'resumeToolRun', 'resumeModelRun',
    'listAgentPermissions', 'setAgentPermission', 'getToolStage',
    'listAgentPermissionEvents', 'setToolStage']);
    expect(await api.getAppInfo()).toEqual(payload);
    expect(expose).toHaveBeenCalledTimes(1);
    expect(require).toHaveBeenCalledWith('electron');
    expect(require).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledExactlyOnceWith('app:get-info');
  });

  it.each([
    { ok: true, data: { name: '', version: '0.1.0' } },
    { ok: true, data: { name: 'Aether', version: 1 } },
    { ok: true, data: { name: 'Aether', version: 'x'.repeat(31) } },
    { name: 'Aether', version: '0.1.0' },
    { ok: false, error: { code: 'UNKNOWN', message: 'unknown error' } },
    { ok: false, error: { code: 'INTERNAL_ERROR', message: 'C:\\private\\secret-key' } },
    { ok: false, error: { ...failure('FORBIDDEN').error, stack: 'private-stack' } },
    { ok: true, data: { name: 'Aether', version: '0.1.0', privatePath: 'C:\\private' } },
    { ok: true, data: { name: 'Aether', version: '0.1.0' }, extra: 'not-allowed' },
    null,
  ])('rejects malformed main-process replies: %j', async (payload) => {
    expect(await execute(payload).api.getAppInfo()).toEqual(failure('INVALID_RESPONSE'));
  });

  it('maps IPC rejection to a fixed error without leaking raw details or fabricating a version', async () => {
    expect(await execute(new Error('C:\\private\\secret-key\nprivate-stack'), true).api.getAppInfo())
      .toEqual(failure('IPC_UNAVAILABLE'));
  });

  it('also sanitizes a synchronous invoke exception', async () => {
    const { api, invoke } = execute(null);
    invoke.mockImplementationOnce(() => { throw new Error('C:\\private\\secret-key'); });
    expect(await api.getAppInfo()).toEqual(failure('IPC_UNAVAILABLE'));
  });

  it.each(errorCodeSchema.options)('preserves a validated %s result', async (code) => {
    expect(await execute(failure(code)).api.getAppInfo()).toEqual(failure(code));
  });

  it('rejects runtime arguments before invoking Main', async () => {
    const { api, invoke } = execute(null);
    for (const argument of [undefined, null, {}, 'arbitrary-channel']) {
      expect(await Reflect.apply(api.getAppInfo, undefined, [argument])).toEqual(failure('VALIDATION_ERROR'));
    }
    expect(invoke).not.toHaveBeenCalled();
  });

  it('does not expose an arbitrary channel, Electron, or database API', () => {
    const { api } = execute(null);
    for (const method of ['invoke', 'send', 'ipcRenderer', 'query', 'execute', 'getDatabase']) {
      expect(Reflect.get(api, method)).toBeUndefined();
    }
  });

  it('lists tools and validates tool execution without accepting renderer context', async () => {
    const requestId = '00000000-0000-4000-8000-000000000001';
    const listed = execute({ ok: true, data: [] });
    expect(await listed.api.listTools()).toEqual({ ok: true, data: [] });
    expect(listed.invoke).toHaveBeenCalledExactlyOnceWith('tool:list');

    const executed = execute({ ok: true, data: {
      status: 'invalid', requestId, reason: 'POLICY_ERROR', externalOutcome: 'not_started',
    } });
    for (const request of [null, {}, { toolId: 'echo', input: {}, context: {} }]) {
      expect(await executed.api.executeTool(request)).toEqual(failure('VALIDATION_ERROR'));
    }
    expect(executed.invoke).not.toHaveBeenCalled();
  });

  it('passes a valid tool request to Main and validates its result', async () => {
    const requestId = '00000000-0000-4000-8000-000000000002';
    const { api, invoke } = execute({ ok: true, data: {
      status: 'invalid', requestId, reason: 'POLICY_ERROR', externalOutcome: 'not_started',
    } });
    const request = { toolId: 'echo', input: { value: 'ok' }, requestId };
    expect(await api.executeTool(request)).toEqual({ ok: true, data: {
      status: 'invalid', requestId, reason: 'POLICY_ERROR', externalOutcome: 'not_started',
    } });
    expect(invoke).toHaveBeenCalledExactlyOnceWith('tool:execute', request);
  });

  it('validates tool cancellation and returns only a fixed status', async () => {
    const requestId = '00000000-0000-4000-8000-000000000003';
    const { api, invoke } = execute({ ok: true, data: { status: 'cancelled' } });
    expect(await api.cancelTool({ requestId })).toEqual({ ok: true, data: { status: 'cancelled' } });
    expect(invoke).toHaveBeenCalledExactlyOnceWith('tool:cancel', { requestId });
    for (const input of [undefined, {}, { requestId: 'bad' }, { requestId, toolId: 'echo' }]) {
      expect(await api.cancelTool(input)).toEqual(failure('VALIDATION_ERROR'));
    }
    const malformed = execute({ ok: true, data: { status: 'ok' } });
    expect(await malformed.api.cancelTool({ requestId })).toEqual(failure('INVALID_RESPONSE'));
    const rejected = execute(new Error('private'), true);
    expect(await rejected.api.cancelTool({ requestId })).toEqual(failure('IPC_UNAVAILABLE'));
  });

  it('validates Agent read requests before invoking Main and validates replies', async () => {
    const payload = { ok: true, data: { items: [] } };
    const { api, invoke } = execute(payload);
    expect(await api.listAgents({ limit: 20 })).toEqual(payload);
    expect(invoke).toHaveBeenCalledWith('agent:list', { limit: 20 });
    for (const input of [undefined, {}, { limit: 0 }, { limit: 21 }, { limit: '1' }]) {
      expect(await api.listAgents(input)).toEqual(failure('VALIDATION_ERROR'));
    }
    expect(await api.getAgent('bad')).toEqual(failure('VALIDATION_ERROR'));
    expect(invoke).toHaveBeenCalledTimes(1);
    const malformed = execute({ ok: true, data: { items: [{ id: 'bad' }] } });
    expect(await malformed.api.listAgents({ limit: 1 })).toEqual(failure('INVALID_RESPONSE'));
  });

  it('validates Agent delete requests before invoking Main', async () => {
    const id = '00000000-0000-4000-8000-000000000001';
    const payload = { ok: true, data: null };
    const { api, invoke } = execute(payload);
    expect(await api.deleteAgent({ id, expectedVersion: 1 })).toEqual(payload);
    expect(invoke).toHaveBeenCalledExactlyOnceWith('agent:delete', { id, expectedVersion: 1 });
    for (const input of [undefined, {}, { id: 'bad', expectedVersion: 1 },
      { id, expectedVersion: 0 }, { id, expectedVersion: 1.5 },
      { id, expectedVersion: 1, force: true }, { id, expectedVersion: 1, secret: 'x' }]) {
      expect(await api.deleteAgent(input)).toEqual(failure('VALIDATION_ERROR'));
    }
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it('validates Agent delete replies and sanitizes rejection', async () => {
    const malformed = execute({ ok: true, data: {} });
    expect(await malformed.api.deleteAgent({
      id: '00000000-0000-4000-8000-000000000001', expectedVersion: 1,
    })).toEqual(failure('INVALID_RESPONSE'));
    for (const payload of [{ ok: true, data: null, extra: true }, { ok: true }]) {
      expect(await execute(payload).api.deleteAgent({
        id: '00000000-0000-4000-8000-000000000001', expectedVersion: 1,
      })).toEqual(failure('INVALID_RESPONSE'));
    }
    expect(await execute(failure('CONFLICT')).api.deleteAgent({
      id: '00000000-0000-4000-8000-000000000001', expectedVersion: 1,
    })).toEqual(failure('CONFLICT'));
    expect(await execute(new Error('C:\\private\\secret-key'), true).api.deleteAgent({
      id: '00000000-0000-4000-8000-000000000001', expectedVersion: 1,
    })).toEqual(failure('IPC_UNAVAILABLE'));
  });

  it('validates model writes before invoking Main and validates replies', async () => {
    const id = '00000000-0000-4000-8000-000000000020';
    const draft = {
      name: 'Local candidate', providerType: 'ollama' as const, baseUrl: 'http://127.0.0.1:11434',
      modelName: 'llama3', capabilities: { streaming: true, toolCalling: false },
    };
    const model = { ...draft, id, version: 1,
      createdAt: '2026-11-12T01:00:00.000Z', updatedAt: '2026-11-12T01:00:00.000Z',
      credentialBound: false };
    const created = execute({ ok: true, data: model });
    expect(await created.api.createModel(draft)).toEqual({ ok: true, data: model });
    expect(created.invoke).toHaveBeenCalledExactlyOnceWith('model:create', draft);
    for (const input of [undefined, {}, { ...draft, credentialRef: `credential:${id}` },
      { ...draft, secret: 'not-allowed' }, { ...draft, capabilities: { streaming: true } },
      { ...draft, baseUrl: 'https://api.example.test/v1' }]) {
      expect(await created.api.createModel(input)).toEqual(failure('VALIDATION_ERROR'));
    }
    expect(created.invoke).toHaveBeenCalledTimes(1);

    const updated = execute({ ok: true, data: { ...model, version: 2, name: 'Updated' } });
    const request = { id, expectedVersion: 1, draft: { ...draft, name: 'Updated' } };
    expect(await updated.api.updateModel(request)).toEqual({ ok: true, data: { ...model, version: 2, name: 'Updated' } });
    expect(updated.invoke).toHaveBeenCalledExactlyOnceWith('model:update', request);
    for (const input of [undefined, {}, { id: 'bad', expectedVersion: 1, draft },
      { id, expectedVersion: 0, draft }, { id, expectedVersion: 1, draft, force: true }]) {
      expect(await updated.api.updateModel(input)).toEqual(failure('VALIDATION_ERROR'));
    }
    expect(updated.invoke).toHaveBeenCalledTimes(1);
  });

  it('validates model delete requests and replies', async () => {
    const id = '00000000-0000-4000-8000-000000000020';
    const payload = { ok: true, data: { id } };
    const { api, invoke } = execute(payload);
    expect(await api.deleteModel({ id, expectedVersion: 1 })).toEqual(payload);
    expect(invoke).toHaveBeenCalledExactlyOnceWith('model:delete', { id, expectedVersion: 1 });
    for (const input of [undefined, {}, { id: 'bad', expectedVersion: 1 },
      { id, expectedVersion: 0 }, { id, expectedVersion: 1, force: true }]) {
      expect(await api.deleteModel(input)).toEqual(failure('VALIDATION_ERROR'));
    }
    expect(invoke).toHaveBeenCalledTimes(1);
    for (const malformed of [{ ok: true, data: {} }, { ok: true, data: null },
      { ok: true, data: { id }, extra: true }, { ok: true }]) {
      expect(await execute(malformed).api.deleteModel({ id, expectedVersion: 1 }))
        .toEqual(failure('INVALID_RESPONSE'));
    }
    expect(await execute(failure('CONFLICT')).api.deleteModel({ id, expectedVersion: 1 }))
      .toEqual(failure('CONFLICT'));
    expect(await execute(new Error('C:\\private\\secret-key'), true)
      .api.deleteModel({ id, expectedVersion: 1 })).toEqual(failure('IPC_UNAVAILABLE'));
  });

  it('validates credential save requests and replies without echoing the secret', async () => {
    const id = '00000000-0000-4000-8000-000000000020';
    const request = { id, expectedVersion: 1, secret: 'sk-test-credential-value' };
    const model = {
      id, version: 2, name: 'Local candidate', providerType: 'ollama' as const,
      baseUrl: 'http://127.0.0.1:11434', modelName: 'llama3',
      capabilities: { streaming: true, toolCalling: false },
      createdAt: '2026-11-12T01:00:00.000Z', updatedAt: '2026-11-12T02:00:00.000Z',
      credentialBound: true,
    };
    const payload = { ok: true, data: { model, credentialBound: true } };
    const { api, invoke } = execute(payload);
    expect(await api.saveModelCredential(request)).toEqual(payload);
    expect(invoke).toHaveBeenCalledExactlyOnceWith('credential:save', request);
    for (const input of [undefined, {}, { id, expectedVersion: 1 },
      { id, expectedVersion: 1, secret: '' }, { id, expectedVersion: 1, secret: 'line\nbreak' },
      { id, expectedVersion: 1, secret: ' value ' },
      { ...request, credentialRef: `credential:${id}` }, { ...request, apiKey: 'extra' },
      { id: 'bad', expectedVersion: 1, secret: 'x' }, { id, expectedVersion: 1.5, secret: 'x' }]) {
      expect(await api.saveModelCredential(input)).toEqual(failure('VALIDATION_ERROR'));
    }
    expect(invoke).toHaveBeenCalledTimes(1);
    for (const malformed of [
      { ok: true, data: { model } },
      { ok: true, data: { model, credentialBound: true, secret: request.secret } },
      { ok: true, data: { model: { ...model, credentialRef: `credential:${id}` }, credentialBound: true } },
      { ok: true, data: { model, credentialBound: false } },
      { ok: true },
    ]) {
      expect(await execute(malformed).api.saveModelCredential(request))
        .toEqual(failure('INVALID_RESPONSE'));
    }
    expect(await execute(failure('CREDENTIAL_UNAVAILABLE')).api.saveModelCredential(request))
      .toEqual(failure('CREDENTIAL_UNAVAILABLE'));
    expect(await execute(new Error('C:\\private\\secret-key'), true)
      .api.saveModelCredential(request)).toEqual(failure('IPC_UNAVAILABLE'));
  });

  it('validates credential delete requests and replies', async () => {
    const id = '00000000-0000-4000-8000-000000000020';
    const request = { id, expectedVersion: 2 };
    const model = {
      id, version: 3, name: 'Local candidate', providerType: 'ollama' as const,
      baseUrl: 'http://127.0.0.1:11434', modelName: 'llama3',
      capabilities: { streaming: true, toolCalling: false },
      createdAt: '2026-11-12T01:00:00.000Z', updatedAt: '2026-11-12T03:00:00.000Z',
      credentialBound: false,
    };
    const payload = { ok: true, data: { model, credentialBound: false } };
    const { api, invoke } = execute(payload);
    expect(await api.deleteModelCredential(request)).toEqual(payload);
    expect(invoke).toHaveBeenCalledExactlyOnceWith('credential:delete', request);
    for (const input of [undefined, {}, { id, expectedVersion: 2, secret: 'not-allowed' },
      { id: 'bad', expectedVersion: 2 }, { id, expectedVersion: 0 }, { id, expectedVersion: 2, force: true }]) {
      expect(await api.deleteModelCredential(input)).toEqual(failure('VALIDATION_ERROR'));
    }
    expect(invoke).toHaveBeenCalledTimes(1);
    for (const malformed of [{ ok: true, data: {} }, { ok: true, data: null },
      { ok: true, data: { model, credentialBound: false }, extra: true }, { ok: true }]) {
      expect(await execute(malformed).api.deleteModelCredential(request))
        .toEqual(failure('INVALID_RESPONSE'));
    }
    expect(await execute(failure('CONFLICT')).api.deleteModelCredential(request))
      .toEqual(failure('CONFLICT'));
    expect(await execute(new Error('C:\\private\\secret-key'), true)
      .api.deleteModelCredential(request)).toEqual(failure('IPC_UNAVAILABLE'));
  });

  it('sends only a model id for provider connection tests', async () => {
    const id = '00000000-0000-4000-8000-000000000001';
    const payload = { ok: true, data: {
      providerType: 'openai-compatible', modelName: 'test-model', latencyMs: 12,
      checkedAt: '2026-11-12T01:00:00.000Z',
    } };
    const { api, invoke } = execute(payload);
    expect(await api.testProviderConnection({ modelConfigId: id })).toEqual(payload);
    expect(invoke).toHaveBeenCalledExactlyOnceWith('provider:test-connection', { modelConfigId: id });
    for (const input of [undefined, {}, { modelConfigId: 'bad' },
      { modelConfigId: id, baseUrl: 'https://api.example.test/v1' },
      { modelConfigId: id, credential: 'secret' }]) {
      expect(await api.testProviderConnection(input)).toEqual(failure('VALIDATION_ERROR'));
    }
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it('validates provider cancel requests and null results', async () => {
    const id = '00000000-0000-4000-8000-000000000001';
    const payload = { ok: true, data: null };
    const { api, invoke } = execute(payload);
    expect(await api.cancelProviderConnection({ modelConfigId: id })).toEqual(payload);
    expect(invoke).toHaveBeenCalledExactlyOnceWith('provider:cancel-test', { modelConfigId: id });
    for (const input of [undefined, {}, { modelConfigId: 'bad' },
      { modelConfigId: id, baseUrl: 'https://api.example.test/v1' }]) {
      expect(await api.cancelProviderConnection(input)).toEqual(failure('VALIDATION_ERROR'));
    }
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it('sends only a saved model id and prompt for one-shot invocation', async () => {
    const id = '00000000-0000-4000-8000-000000000001';
    const payload = { ok: true, data: {
      providerType: 'ollama', modelName: 'qwen2.5:3b', text: 'AETHER_OK',
      truncated: false, latencyMs: 42, completedAt: '2026-11-13T01:00:00.000Z',
    } };
    const { api, invoke } = execute(payload);
    const request = { modelConfigId: id, prompt: 'Reply with AETHER_OK.' };
    expect(await api.invokeModel(request)).toEqual(payload);
    expect(invoke).toHaveBeenCalledExactlyOnceWith('model:invoke', request);
    for (const input of [undefined, {}, { modelConfigId: 'bad', prompt: 'hello' },
      { modelConfigId: id, prompt: '' }, { modelConfigId: id, prompt: 'hello', maxTokens: 1 },
      { modelConfigId: id, prompt: 'hello', baseUrl: 'http://127.0.0.1:11434' }]) {
      expect(await api.invokeModel(input)).toEqual(failure('VALIDATION_ERROR'));
    }
    expect(invoke).toHaveBeenCalledTimes(1);
    for (const malformed of [{ ok: true, data: { ...payload.data, text: '' } },
      { ok: true, data: { ...payload.data, raw: 'provider body' } },
      { ok: true, data: { ...payload.data, latencyMs: -1 } },
      { ok: false, error: { code: 'INTERNAL_ERROR', message: 'raw provider body' } }]) {
      expect(await execute(malformed).api.invokeModel(request))
        .toEqual(failure('INVALID_RESPONSE'));
    }
    expect(await execute(new Error('C:\\private\\secret-key'), true)
      .api.invokeModel(request)).toEqual(failure('IPC_UNAVAILABLE'));
  });

  it('validates model invocation cancel requests and null results', async () => {
    const id = '00000000-0000-4000-8000-000000000001';
    const payload = { ok: true, data: null };
    const { api, invoke } = execute(payload);
    expect(await api.cancelModelInvocation({ modelConfigId: id })).toEqual(payload);
    expect(invoke).toHaveBeenCalledExactlyOnceWith('model:cancel-invocation', {
      modelConfigId: id,
    });
    for (const input of [undefined, {}, { modelConfigId: 'bad' },
      { modelConfigId: id, prompt: 'not-allowed' }]) {
      expect(await api.cancelModelInvocation(input)).toEqual(failure('VALIDATION_ERROR'));
    }
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it('rejects malformed provider replies and sanitizes rejection', async () => {
    const id = '00000000-0000-4000-8000-000000000001';
    for (const payload of [
      { ok: true, data: { providerType: 'openai-compatible' } },
      { ok: true, data: { providerType: 'openai-compatible', modelName: 'x',
        latencyMs: 1, checkedAt: '2026-11-12T01:00:00.000Z', apiKey: 'secret' } },
      { ok: false, error: { code: 'INTERNAL_ERROR', message: 'raw provider body' } },
    ]) {
      expect(await execute(payload).api.testProviderConnection({ modelConfigId: id }))
        .toEqual(failure('INVALID_RESPONSE'));
    }
    expect(await execute(new Error('C:\\private\\secret-key'), true)
      .api.testProviderConnection({ modelConfigId: id })).toEqual(failure('IPC_UNAVAILABLE'));
  });
});
