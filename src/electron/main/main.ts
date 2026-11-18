import { app, BrowserWindow, ipcMain } from 'electron';
import { z } from 'zod';
import { dirname, join, isAbsolute, normalize, parse, relative, sep } from 'node:path';
import { lstatSync, mkdirSync, realpathSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  APP_GET_INFO, appInfoRequestSchema, appInfoSchema, AGENT_LIST, AGENT_GET,
  AGENT_HISTORY, AGENT_CREATE, AGENT_UPDATE, AGENT_DELETE,
  agentListIpcRequestSchema, agentPageSchema, agentGetIpcRequestSchema,
  agentHistoryIpcRequestSchema, agentHistoryPageSchema, agentCreateIpcRequestSchema, agentUpdateIpcRequestSchema,
  agentDeleteIpcRequestSchema,
  MODEL_LIST, modelListIpcRequestSchema, modelPageSchema,
  MODEL_CREATE, MODEL_UPDATE, MODEL_DELETE, modelCreateIpcRequestSchema, modelUpdateIpcRequestSchema,
  modelDeleteIpcRequestSchema, modelDeletePayloadSchema,
  CREDENTIAL_SAVE, CREDENTIAL_DELETE, credentialSaveIpcRequestSchema,
  credentialDeleteIpcRequestSchema,
  SETTINGS_GET, SETTINGS_INIT, SETTINGS_UPDATE,
  settingsUpdateIpcRequestSchema, appSettingsSchema,
  PROVIDER_TEST_CONNECTION, PROVIDER_CANCEL_TEST,
  MODEL_INVOKE, MODEL_CANCEL_INVOCATION,
  TOOL_LIST, TOOL_EXECUTE, TOOL_CANCEL, toolListIpcRequestSchema, toolCatalogSchema,
  RUN_START, RUN_CANCEL, RUN_TOOL, RUN_RESUME, RUN_RESUME_MODEL,
  runStartIpcRequestSchema, runCancelIpcRequestSchema,
  runToolIpcRequestSchema, runResumeIpcRequestSchema, runResumeModelIpcRequestSchema,
  RUN_LIST, RUN_GET, runListIpcRequestSchema, runGetIpcRequestSchema,
  APPROVAL_LIST, APPROVAL_RESOLVE, APPROVAL_RUN, approvalListIpcRequestSchema,
  approvalResolveIpcRequestSchema, approvalRunIpcRequestSchema,
  PERMISSION_LIST, PERMISSION_SET, PERMISSION_EVENTS, TOOL_STAGE_GET, TOOL_STAGE_SET,
  permissionListIpcRequestSchema,
  permissionSetIpcRequestSchema, permissionEventsIpcRequestSchema,
  toolStageGetIpcRequestSchema, toolStageSetIpcRequestSchema,
} from '../../shared/ipc.js';
import { agentDefinitionSchema } from '../../shared/agent-definition.js';
import { publicModelConfigSchema } from '../../shared/model-config.js';
import { modelCredentialResultSchema } from '../../shared/model-provider.js';
import { createRequestHandler } from './ipc/handle-request.js';
import { IpcFailure } from './ipc/handle-request.js';
import { createToolCancelHandler, createToolExecuteHandler } from './ipc/tool-ipc.js';
import { isTrustedSource, type IpcSource } from './ipc/trusted-source.js';
import { installPagePolicy } from './page-policy.js';
import { acquireSingleInstanceLock } from './single-instance.js';
import { DatabaseManager } from './database/database-manager.js';
import { AgentRepository } from './database/agent-repository.js';
import { AgentService } from './services/agent-service.js';
import { RunRepository, RunError } from './database/run-repository.js';
import { PendingTurnRepository } from './database/pending-turn-repository.js';
import { ElectronPendingTurnCipher } from './database/electron-pending-turn-cipher.js';
import { PermissionGrantRepository, PermissionGrantError } from './database/permission-grant-repository.js';
import { registerWorkspaceMetadataTools } from './tools/builtin/workspace-metadata.js';
import { registerWorkspaceWriteTools } from './tools/builtin/workspace-write.js';
import { AgentRuntimeService } from './services/agent-runtime-service.js';
import {
  runPageSchema, runDetailSchema, runRuntimeResultSchema, approvalRunResultSchema,
} from '../../shared/run.js';
import { approvalPublicSchema } from '../../shared/approval.js';
import { permissionGrantEventSchema, permissionGrantViewSchema, toolStageViewSchema }
  from '../../shared/permission.js';
import { ConfigurationRepository } from './database/configuration-repository.js';
import { ConfigurationService } from './services/configuration-service.js';
import { CredentialService } from './services/credential-service.js';
import { ProviderConnectionService } from './services/provider-connection-service.js';
import { ModelInvocationService } from './services/model-invocation-service.js';
import {
  createProviderConnectionCancelHandler, createProviderConnectionTestHandler,
  ProviderConnectionCoordinator,
} from './ipc/provider-connection-ipc.js';
import {
  createModelInvocationCancelHandler, createModelInvokeHandler,
  ModelInvocationCoordinator,
} from './ipc/model-invocation-ipc.js';
import { createProviderMap } from './providers/provider-adapters.js';
import { NodeHttpTransport } from './providers/http-transport.js';
import { createElectronCredentialStore } from './providers/electron-credential-store.js';
import { policyReferenceExists } from './tools/policy-catalog.js';
import type { ToolRuntime } from './tools/runtime.js';
import { runStartup } from './startup.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

type IsolationConfiguration = {
  schema: 'aas-electron-isolation/1';
  runId: string;
  repository: string;
  root: string;
  mainEntry: string;
  rendererEntry: string;
  preloadEntry: string;
  userData: string;
  sessionData: string;
};

function readIsolationConfiguration(raw: string | undefined): IsolationConfiguration | undefined {
  if (raw === undefined) return undefined;
  try {
    if (raw.length > 8192) throw new Error();
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
    const config = value as IsolationConfiguration;
    if (Object.keys(config).sort().join(',')
      !== 'mainEntry,preloadEntry,rendererEntry,repository,root,runId,schema,sessionData,userData'
      || config.schema !== 'aas-electron-isolation/1'
      || typeof config.runId !== 'string' || !/^[a-zA-Z0-9-]{1,80}$/u.test(config.runId))
      throw new Error();
    const pathKeys = ['repository', 'root', 'mainEntry', 'rendererEntry',
      'preloadEntry', 'userData', 'sessionData'] as const;
    for (const key of pathKeys) {
      const file = config[key];
      if (typeof file !== 'string' || file.length > 240 || !isAbsolute(file)
        || normalize(file) !== file || [...file].some((char) => char.charCodeAt(0) < 32)
        || file.split(/[\\/]/u).includes('..')) throw new Error();
      if (process.platform === 'win32' && (!/^[a-z]:\\/iu.test(file)
        || file.slice(2).includes(':') || file.slice(3).split('\\').some((part) =>
          /[. ]$/u.test(part) || /[<>"|?*]/u.test(part)
          || /^(con|prn|aux|nul|com[0-9]|lpt[0-9])([.]|$)/iu.test(part)))) throw new Error();
      let current = parse(file).root;
      for (const component of relative(current, file).split(sep).filter(Boolean)) {
        current = join(current, component);
        const stat = lstatSync(current);
        if (stat.isSymbolicLink() || realpathSync.native(current) !== current) throw new Error();
        if (current !== file && !stat.isDirectory()) throw new Error();
      }
      const stat = lstatSync(file);
      if (['mainEntry', 'rendererEntry', 'preloadEntry'].includes(key)
        ? !stat.isFile() : !stat.isDirectory()) throw new Error();
    }
    const contains = (parent: string, child: string) => {
      const rel = relative(parent.toLowerCase(), child.toLowerCase());
      return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`));
    };
    if (contains(config.repository, config.root) || contains(config.root, config.repository))
      throw new Error();
    const expected = {
      mainEntry: join(config.root, 'main/electron/main/main.js'),
      rendererEntry: join(config.root, 'renderer/index.html'),
      preloadEntry: join(config.root, 'preload/preload.cjs'),
      userData: join(config.root, 'userData'),
      sessionData: join(config.root, 'sessionData'),
    };
    for (const key of Object.keys(expected) as (keyof typeof expected)[])
      if (config[key] !== expected[key]) throw new Error();
    if (config.mainEntry !== fileURLToPath(import.meta.url)) throw new Error();
    return Object.freeze(config);
  } catch {
    throw new Error('INVALID_ELECTRON_ISOLATION_CONFIGURATION');
  }
}

// An invalid explicit request must fail before IPC, database, or window startup.
const isolation = readIsolationConfiguration(process.env.AAS_ELECTRON_ISOLATION);
if (isolation) {
  app.setPath('userData', isolation.userData);
  app.setPath('sessionData', isolation.sessionData);
}
const isDevelopment = !isolation && !app.isPackaged;
const rendererFile = isolation?.rendererEntry ?? join(__dirname, '../../../dist/renderer/index.html');
const preloadFile = isolation?.preloadEntry ?? join(__dirname, '../preload/preload.cjs');
const trustedTarget = isDevelopment ? 'http://127.0.0.1:5173/' : pathToFileURL(rendererFile).href;
const managedWindows = new Set<BrowserWindow>();
function focusPrimaryWindow(): void {
  const [window] = managedWindows;
  if (!window) return;
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}
// Isolation fixtures intentionally run independent roots in the same host, so
// they bypass the profile singleton; normal packaged/development startup keeps it.
const hasSingleInstance = isolation !== undefined
  ? true
  : acquireSingleInstanceLock(
    app as unknown as Parameters<typeof acquireSingleInstanceLock>[0],
    focusPrimaryWindow,
  );
let databaseManager: DatabaseManager | undefined;
let agentService: AgentService | undefined;
let runRepository: RunRepository | undefined;
let agentRuntimeService: AgentRuntimeService | undefined;
let configurationService: ConfigurationService | undefined;
let credentialService: CredentialService | undefined;
let providerConnectionCoordinator: ProviderConnectionCoordinator | undefined;
let modelInvocationCoordinator: ModelInvocationCoordinator | undefined;
let toolRuntime: ToolRuntime | undefined;
let permissionGrantRepository: PermissionGrantRepository | undefined;
type MainErrorCode = 'VALIDATION_ERROR' | 'FORBIDDEN' | 'NOT_FOUND' | 'CONFLICT'
  | 'DATABASE_ERROR' | 'CREDENTIAL_UNAVAILABLE' | 'INTERNAL_ERROR';
function mainErrorCode(code: string): MainErrorCode {
  return ['VALIDATION_ERROR', 'FORBIDDEN', 'NOT_FOUND', 'CONFLICT',
    'DATABASE_ERROR', 'CREDENTIAL_UNAVAILABLE', 'INTERNAL_ERROR'].includes(code)
    ? code as MainErrorCode : 'INTERNAL_ERROR';
}

function createWindow(): void {
  const window = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 960,
    minHeight: 640,
    backgroundColor: '#0b0f14',
    webPreferences: {
      preload: preloadFile,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: false,
    },
  });
  managedWindows.add(window);
  const contents = window.webContents;
  installPagePolicy(contents, trustedTarget);
  contents.once('destroyed', () => toolRuntime?.cancelOwner(contents));
  window.on('closed', () => managedWindows.delete(window));

  if (isDevelopment) {
    void window.loadURL(trustedTarget).catch(() => console.warn('Renderer load failed'));
  } else {
    void window.loadFile(rendererFile).catch(() => console.warn('Renderer load failed'));
  }
}

ipcMain.handle(APP_GET_INFO, createRequestHandler({
  isAllowed: (event: IpcSource) => isTrustedSource(event, managedWindows, trustedTarget),
  requestSchema: appInfoRequestSchema,
  responseSchema: appInfoSchema,
  execute: () => ({ name: 'Aether Agent Studio', version: app.getVersion() }),
  diagnose: (diagnostic) => console.warn('app:get-info failed', diagnostic),
}));

const agentRequestCommon = {
  isAllowed: (event: IpcSource) => isTrustedSource(event, managedWindows, trustedTarget),
};
ipcMain.handle(AGENT_LIST, createRequestHandler({
  ...agentRequestCommon,
  requestSchema: agentListIpcRequestSchema,
  responseSchema: agentPageSchema,
  execute: ([request]) => {
    if (!agentService) throw new IpcFailure('DATABASE_ERROR');
    const result = agentService.list(request);
    if (!result.ok) throw new IpcFailure(mainErrorCode(result.error.code));
    return result.data;
  },
  diagnose: (diagnostic) => console.warn('agent:list failed', diagnostic),
}));
ipcMain.handle(AGENT_GET, createRequestHandler({
  ...agentRequestCommon,
  requestSchema: agentGetIpcRequestSchema,
  responseSchema: agentDefinitionSchema,
  execute: ([id]) => {
    if (!agentService) throw new IpcFailure('DATABASE_ERROR');
    const result = agentService.get(id);
    if (!result.ok) throw new IpcFailure(mainErrorCode(result.error.code));
    return result.data;
  },
  diagnose: (diagnostic) => console.warn('agent:get failed', diagnostic),
}));
ipcMain.handle(AGENT_HISTORY, createRequestHandler({
  ...agentRequestCommon,
  requestSchema: agentHistoryIpcRequestSchema,
  responseSchema: agentHistoryPageSchema,
  execute: ([request]) => {
    if (!agentService) throw new IpcFailure('DATABASE_ERROR');
    const result = agentService.listVersions(request);
    if (!result.ok) throw new IpcFailure(mainErrorCode(result.error.code));
    return result.data;
  },
  diagnose: (diagnostic) => console.warn('agent:history failed', diagnostic),
}));
ipcMain.handle(AGENT_CREATE, createRequestHandler({
  ...agentRequestCommon, requestSchema: agentCreateIpcRequestSchema, responseSchema: agentDefinitionSchema,
  execute: ([draft]) => {
    if (!agentService) throw new IpcFailure('DATABASE_ERROR');
    const result = agentService.create(draft);
    if (!result.ok) throw new IpcFailure(mainErrorCode(result.error.code));
    return result.data;
  }, diagnose: (diagnostic) => console.warn('agent:create failed', diagnostic),
}));
ipcMain.handle(AGENT_UPDATE, createRequestHandler({
  ...agentRequestCommon, requestSchema: agentUpdateIpcRequestSchema, responseSchema: agentDefinitionSchema,
  execute: ([request]) => {
    if (!agentService) throw new IpcFailure('DATABASE_ERROR');
    const result = agentService.update(request);
    if (!result.ok) throw new IpcFailure(mainErrorCode(result.error.code));
    return result.data;
  }, diagnose: (diagnostic) => console.warn('agent:update failed', diagnostic),
}));
ipcMain.handle(AGENT_DELETE, createRequestHandler({
  ...agentRequestCommon, requestSchema: agentDeleteIpcRequestSchema, responseSchema: z.null(),
  execute: ([request]) => {
    if (!agentService) throw new IpcFailure('DATABASE_ERROR');
    const result = agentService.delete(request);
    if (!result.ok) throw new IpcFailure(mainErrorCode(result.error.code));
    return null;
  }, diagnose: (diagnostic) => console.warn('agent:delete failed', diagnostic),
}));
ipcMain.handle(MODEL_LIST, createRequestHandler({
  ...agentRequestCommon,
  requestSchema: modelListIpcRequestSchema,
  responseSchema: modelPageSchema,
  execute: ([request]) => {
    if (!configurationService) throw new IpcFailure('DATABASE_ERROR');
    const result = configurationService.listModels(request);
    if (!result.ok) throw new IpcFailure(mainErrorCode(result.error.code));
    return result.data;
  },
  diagnose: (diagnostic) => console.warn('model:list failed', diagnostic),
}));
ipcMain.handle(MODEL_CREATE, createRequestHandler({
  ...agentRequestCommon, requestSchema: modelCreateIpcRequestSchema, responseSchema: publicModelConfigSchema,
  execute: ([draft]) => {
    if (!configurationService) throw new IpcFailure('DATABASE_ERROR');
    const result = configurationService.createModel(draft);
    if (!result.ok) throw new IpcFailure(mainErrorCode(result.error.code));
    return result.data;
  }, diagnose: (diagnostic) => console.warn('model:create failed', diagnostic),
}));
ipcMain.handle(MODEL_UPDATE, createRequestHandler({
  ...agentRequestCommon, requestSchema: modelUpdateIpcRequestSchema, responseSchema: publicModelConfigSchema,
  execute: ([request]) => {
    if (!configurationService) throw new IpcFailure('DATABASE_ERROR');
    const result = configurationService.updateModel(request);
    if (!result.ok) throw new IpcFailure(mainErrorCode(result.error.code));
    return result.data;
  }, diagnose: (diagnostic) => console.warn('model:update failed', diagnostic),
}));
ipcMain.handle(MODEL_DELETE, createRequestHandler({
  ...agentRequestCommon, requestSchema: modelDeleteIpcRequestSchema, responseSchema: modelDeletePayloadSchema,
  execute: ([request]) => {
    if (!configurationService) throw new IpcFailure('DATABASE_ERROR');
    const result = configurationService.deleteModel(request);
    if (!result.ok) throw new IpcFailure(mainErrorCode(result.error.code));
    return result.data;
  }, diagnose: (diagnostic) => console.warn('model:delete failed', diagnostic),
}));
ipcMain.handle(CREDENTIAL_SAVE, createRequestHandler({
  ...agentRequestCommon, requestSchema: credentialSaveIpcRequestSchema, responseSchema: modelCredentialResultSchema,
  execute: async ([request]) => {
    if (!credentialService) throw new IpcFailure('CREDENTIAL_UNAVAILABLE');
    const result = await credentialService.save(request);
    if (!result.ok) throw new IpcFailure(mainErrorCode(result.error.code));
    return result.data;
  }, diagnose: (diagnostic) => console.warn('credential:save failed', diagnostic),
}));
ipcMain.handle(CREDENTIAL_DELETE, createRequestHandler({
  ...agentRequestCommon, requestSchema: credentialDeleteIpcRequestSchema, responseSchema: modelCredentialResultSchema,
  execute: async ([request]) => {
    if (!credentialService) throw new IpcFailure('CREDENTIAL_UNAVAILABLE');
    const result = await credentialService.delete(request);
    if (!result.ok) throw new IpcFailure(mainErrorCode(result.error.code));
    return result.data;
  }, diagnose: (diagnostic) => console.warn('credential:delete failed', diagnostic),
}));
const settingsRequestCommon = agentRequestCommon;
ipcMain.handle(SETTINGS_GET, createRequestHandler({
  ...settingsRequestCommon, requestSchema: z.tuple([]), responseSchema: appSettingsSchema,
  execute: () => {
    if (!configurationService) throw new IpcFailure('DATABASE_ERROR');
    const result = configurationService.getSettings();
    if (!result.ok) throw new IpcFailure(mainErrorCode(result.error.code));
    return result.data;
  }, diagnose: (diagnostic) => console.warn('settings:get failed', diagnostic),
}));
ipcMain.handle(SETTINGS_INIT, createRequestHandler({
  ...settingsRequestCommon, requestSchema: z.tuple([]), responseSchema: appSettingsSchema,
  execute: () => {
    if (!configurationService) throw new IpcFailure('DATABASE_ERROR');
    const result = configurationService.initializeSettings();
    if (!result.ok) throw new IpcFailure(mainErrorCode(result.error.code));
    return result.data;
  }, diagnose: (diagnostic) => console.warn('settings:init failed', diagnostic),
}));
ipcMain.handle(SETTINGS_UPDATE, createRequestHandler({
  ...settingsRequestCommon, requestSchema: settingsUpdateIpcRequestSchema,
  responseSchema: appSettingsSchema,
  execute: ([request]) => {
    if (!configurationService) throw new IpcFailure('DATABASE_ERROR');
    const result = configurationService.updateSettings(request);
    if (!result.ok) throw new IpcFailure(mainErrorCode(result.error.code));
    return result.data;
  }, diagnose: (diagnostic) => console.warn('settings:update failed', diagnostic),
}));
ipcMain.handle(PROVIDER_TEST_CONNECTION, createProviderConnectionTestHandler({
  isAllowed: agentRequestCommon.isAllowed,
  coordinator: () => providerConnectionCoordinator,
  diagnose: (diagnostic) => console.warn('provider:test-connection failed', diagnostic),
}));
ipcMain.handle(PROVIDER_CANCEL_TEST, createProviderConnectionCancelHandler({
  isAllowed: agentRequestCommon.isAllowed,
  coordinator: () => providerConnectionCoordinator,
  diagnose: (diagnostic) => console.warn('provider:cancel-test failed', diagnostic),
}));
ipcMain.handle(MODEL_INVOKE, createModelInvokeHandler({
  isAllowed: agentRequestCommon.isAllowed,
  coordinator: () => modelInvocationCoordinator,
  diagnose: (diagnostic) => console.warn('model:invoke failed', diagnostic),
}));
ipcMain.handle(MODEL_CANCEL_INVOCATION, createModelInvocationCancelHandler({
  isAllowed: agentRequestCommon.isAllowed,
  coordinator: () => modelInvocationCoordinator,
  diagnose: (diagnostic) => console.warn('model:cancel-invocation failed', diagnostic),
}));
const runRequestCommon = {
  isAllowed: agentRequestCommon.isAllowed,
};
function runFailure(error: unknown): never {
  if (error instanceof RunError) throw new IpcFailure(error.code);
  throw error;
}
ipcMain.handle(RUN_START, createRequestHandler({
  ...runRequestCommon,
  requestSchema: runStartIpcRequestSchema,
  responseSchema: runRuntimeResultSchema,
  execute: async ([request], event) => {
    if (!agentRuntimeService) throw new IpcFailure('DATABASE_ERROR');
    const result = await agentRuntimeService.run(request, undefined,
      (event as IpcSource | undefined)?.sender);
    if (!result.ok) throw new IpcFailure(mainErrorCode(result.error.code));
    return result.data;
  },
  diagnose: (diagnostic) => console.warn('run:start failed', diagnostic),
}));
ipcMain.handle(RUN_TOOL, createRequestHandler({
  ...runRequestCommon,
  requestSchema: runToolIpcRequestSchema,
  responseSchema: runRuntimeResultSchema,
  execute: async ([request], event) => {
    if (!agentRuntimeService) throw new IpcFailure('DATABASE_ERROR');
    const result = await agentRuntimeService.invokeTool(request, event.sender);
    if (!result.ok) throw new IpcFailure(mainErrorCode(result.error.code));
    return result.data;
  },
  diagnose: (diagnostic) => console.warn('run:tool failed', diagnostic),
}));
ipcMain.handle(RUN_RESUME, createRequestHandler({
  ...runRequestCommon,
  requestSchema: runResumeIpcRequestSchema,
  responseSchema: runRuntimeResultSchema,
  execute: async ([request], event) => {
    if (!agentRuntimeService) throw new IpcFailure('DATABASE_ERROR');
    const result = await agentRuntimeService.resumeTool(request, event.sender);
    if (!result.ok) throw new IpcFailure(mainErrorCode(result.error.code));
    return result.data;
  },
  diagnose: (diagnostic) => console.warn('run:resume failed', diagnostic),
}));
ipcMain.handle(RUN_RESUME_MODEL, createRequestHandler({
  ...runRequestCommon,
  requestSchema: runResumeModelIpcRequestSchema,
  responseSchema: runRuntimeResultSchema,
  execute: async ([request], event) => {
    if (!agentRuntimeService) throw new IpcFailure('DATABASE_ERROR');
    const result = await agentRuntimeService.resumeModel(request,
      (event as IpcSource | undefined)?.sender);
    if (!result.ok) throw new IpcFailure(mainErrorCode(result.error.code));
    return result.data;
  },
  diagnose: (diagnostic) => console.warn('run:resume-model failed', diagnostic),
}));
ipcMain.handle(RUN_CANCEL, createRequestHandler({
  ...runRequestCommon,
  requestSchema: runCancelIpcRequestSchema,
  responseSchema: z.strictObject({ cancelled: z.boolean() }),
  execute: ([request]) => {
    if (!agentRuntimeService) throw new IpcFailure('DATABASE_ERROR');
    return { cancelled: agentRuntimeService.cancel(request.runId) };
  },
  diagnose: (diagnostic) => console.warn('run:cancel failed', diagnostic),
}));
ipcMain.handle(APPROVAL_LIST, createRequestHandler({
  ...runRequestCommon,
  requestSchema: approvalListIpcRequestSchema,
  responseSchema: z.array(approvalPublicSchema).max(50),
  execute: ([request]) => {
    if (!toolRuntime) throw new IpcFailure('DATABASE_ERROR');
    return toolRuntime.listApprovals(request);
  },
  diagnose: (diagnostic) => console.warn('approval:list failed', diagnostic),
}));
ipcMain.handle(APPROVAL_RESOLVE, createRequestHandler({
  ...runRequestCommon,
  requestSchema: approvalResolveIpcRequestSchema,
  responseSchema: approvalPublicSchema,
  execute: ([request]) => {
    if (!toolRuntime) throw new IpcFailure('DATABASE_ERROR');
    const result = toolRuntime.resolveApproval(request.id, request.decision);
    if (!result) throw new IpcFailure('CONFLICT');
    return result;
  },
  diagnose: (diagnostic) => console.warn('approval:resolve failed', diagnostic),
}));
ipcMain.handle(APPROVAL_RUN, createRequestHandler({
  ...runRequestCommon,
  requestSchema: approvalRunIpcRequestSchema,
  responseSchema: approvalRunResultSchema,
  execute: ([request]) => {
    if (!agentRuntimeService) throw new IpcFailure('DATABASE_ERROR');
    const result = agentRuntimeService.findApprovalRun(request);
    if (!result.ok) throw new IpcFailure(mainErrorCode(result.error.code));
    return result.data;
  },
  diagnose: (diagnostic) => console.warn('approval:run failed', diagnostic),
}));
function permissionView(agentId: string) {
  if (!permissionGrantRepository) throw new IpcFailure('DATABASE_ERROR');
  const effective = permissionGrantRepository.effective(agentId);
  return {
    agentId,
    grantVersion: effective.grantVersion,
    grants: permissionGrantRepository.list(agentId).map((grant) => ({
      permission: grant.permission, grantedAt: grant.grantedAt,
      revokedAt: grant.revokedAt, grantVersion: grant.grantVersion,
    })),
    effectivePermissions: [...effective.permissions],
    stage: permissionGrantRepository.getFlagValue('stage'),
  };
}

function permissionFailure(error: unknown): never {
  throw new IpcFailure(error instanceof PermissionGrantError && error.code === 'NOT_FOUND'
    ? 'NOT_FOUND' : error instanceof PermissionGrantError && error.code === 'CONFLICT'
      ? 'CONFLICT' : error instanceof PermissionGrantError && error.code === 'FORBIDDEN'
        ? 'FORBIDDEN' : error instanceof PermissionGrantError
          && error.code === 'VALIDATION_ERROR' ? 'VALIDATION_ERROR' : 'DATABASE_ERROR');
}

ipcMain.handle(PERMISSION_LIST, createRequestHandler({
  ...agentRequestCommon, requestSchema: permissionListIpcRequestSchema,
  responseSchema: permissionGrantViewSchema,
  execute: ([request]) => permissionView(request.agentId),
  diagnose: (diagnostic) => console.warn('permission:list failed', diagnostic),
}));
ipcMain.handle(PERMISSION_SET, createRequestHandler({
  ...agentRequestCommon, requestSchema: permissionSetIpcRequestSchema,
  responseSchema: permissionGrantViewSchema,
  execute: ([request]) => {
    if (!permissionGrantRepository) throw new IpcFailure('DATABASE_ERROR');
    try {
      if (request.granted) {
        permissionGrantRepository.grant(request.agentId, request.permission,
          request.expectedGrantVersion);
      } else {
        permissionGrantRepository.revoke(request.agentId, request.permission,
          'user_revoked', request.expectedGrantVersion);
      }
      return permissionView(request.agentId);
    } catch (error) { permissionFailure(error); }
  },
  diagnose: (diagnostic) => console.warn('permission:set failed', diagnostic),
}));
ipcMain.handle(PERMISSION_EVENTS, createRequestHandler({
  ...agentRequestCommon, requestSchema: permissionEventsIpcRequestSchema,
  responseSchema: z.array(permissionGrantEventSchema).max(50),
  execute: ([request]) => {
    if (!permissionGrantRepository) throw new IpcFailure('DATABASE_ERROR');
    try { return permissionGrantRepository.listEvents(request.agentId, request.limit); }
    catch (error) { permissionFailure(error); }
  },
  diagnose: (diagnostic) => console.warn('permission:events failed', diagnostic),
}));
ipcMain.handle(TOOL_STAGE_GET, createRequestHandler({
  ...agentRequestCommon, requestSchema: toolStageGetIpcRequestSchema,
  responseSchema: toolStageViewSchema,
  execute: () => ({ stage: permissionGrantRepository?.getFlagValue('stage') ?? 0 }),
  diagnose: (diagnostic) => console.warn('tool:stage:get failed', diagnostic),
}));
ipcMain.handle(TOOL_STAGE_SET, createRequestHandler({
  ...agentRequestCommon, requestSchema: toolStageSetIpcRequestSchema,
  responseSchema: toolStageViewSchema,
  execute: ([request]) => {
    if (!permissionGrantRepository) throw new IpcFailure('DATABASE_ERROR');
    try {
      permissionGrantRepository.setFlag('stage', request.stage, 'user');
      return { stage: request.stage };
    } catch (error) { permissionFailure(error); }
  },
  diagnose: (diagnostic) => console.warn('tool:stage:set failed', diagnostic),
}));
ipcMain.handle(RUN_LIST, createRequestHandler({
  ...runRequestCommon,
  requestSchema: runListIpcRequestSchema,
  responseSchema: runPageSchema,
  execute: ([request]) => {
    if (!runRepository) throw new IpcFailure('DATABASE_ERROR');
    try { return runRepository.list(request); } catch (error) { runFailure(error); }
  },
  diagnose: (diagnostic) => console.warn('run:list failed', diagnostic),
}));
ipcMain.handle(RUN_GET, createRequestHandler({
  ...runRequestCommon,
  requestSchema: runGetIpcRequestSchema,
  responseSchema: runDetailSchema,
  execute: ([id]) => {
    if (!runRepository) throw new IpcFailure('DATABASE_ERROR');
    try { return runRepository.detail(id); } catch (error) { runFailure(error); }
  },
  diagnose: (diagnostic) => console.warn('run:get failed', diagnostic),
}));
ipcMain.handle(TOOL_LIST, createRequestHandler({
  ...agentRequestCommon,
  requestSchema: toolListIpcRequestSchema,
  responseSchema: toolCatalogSchema,
  execute: () => {
    if (!toolRuntime) throw new IpcFailure('DATABASE_ERROR');
    return toolRuntime.catalog();
  },
  diagnose: (diagnostic) => console.warn('tool:list failed', diagnostic),
}));
ipcMain.handle(TOOL_EXECUTE, createToolExecuteHandler({
  isAllowed: agentRequestCommon.isAllowed,
  runtime: () => toolRuntime,
  diagnose: (diagnostic) => console.warn('tool:execute failed', diagnostic),
}));
ipcMain.handle(TOOL_CANCEL, createToolCancelHandler({
  isAllowed: agentRequestCommon.isAllowed,
  runtime: () => toolRuntime,
  diagnose: (diagnostic) => console.warn('tool:cancel failed', diagnostic),
}));

if (hasSingleInstance) {
  app.whenReady().then(async () => {
  const manager = new DatabaseManager(app.getPath('userData'));
  databaseManager = manager;
  const startup = await runStartup(manager, {
    onDatabaseReady: (readyManager) => {
      agentService = new AgentService(new AgentRepository(readyManager, policyReferenceExists));
    },
    quit: () => app.quit(),
    warn: (message) => console.warn(message),
    error: (message) => console.error(message),
  });
  // A quit startup must not create a window; both failure paths return here.
  if (startup.status === 'quit') return;
  toolRuntime = startup.toolRuntime;
  runRepository = new RunRepository(manager);
  const configurationRepository = new ConfigurationRepository(manager);
  configurationService = new ConfigurationService(configurationRepository);
  const credentialStore = createElectronCredentialStore();
  credentialService = new CredentialService(configurationRepository, credentialStore);
  const providers = createProviderMap(new NodeHttpTransport());
  providerConnectionCoordinator = new ProviderConnectionCoordinator(
    new ProviderConnectionService(configurationRepository, credentialStore, providers),
  );
  const modelInvocationService = new ModelInvocationService(
    configurationRepository, credentialStore, providers,
  );
  modelInvocationCoordinator = new ModelInvocationCoordinator(modelInvocationService);
  const permissionGrants = new PermissionGrantRepository(manager);
  permissionGrantRepository = permissionGrants;
  if (permissionGrants.getFlagValue('stage') >= 1) {
    const root = join(manager.userDataRoot, 'agent-workspace');
    mkdirSync(root, { recursive: true });
    registerWorkspaceMetadataTools(toolRuntime.registry, { root });
    if (permissionGrants.getFlagValue('stage') >= 2) {
      registerWorkspaceWriteTools(toolRuntime.registry, { root });
    }
  }
  const pendingTurns = new PendingTurnRepository(manager, new ElectronPendingTurnCipher());
  pendingTurns.pruneOrphans();
  agentRuntimeService = new AgentRuntimeService(runRepository!,
    new AgentRepository(manager, policyReferenceExists), {
      invoke: (input, signal) => modelInvocationService.invoke(input, signal),
    }, pendingTurns, {
      execute: (input, owner, agentId) => {
        if (!toolRuntime) throw new Error('TOOL_RUNTIME_UNAVAILABLE');
        const grant = agentId ? permissionGrants.effective(agentId) : undefined;
        return toolRuntime.executeAgent(input, owner,
          agentId && grant ? { agentId, permissions: grant.permissions } : undefined);
      },
    }, {
      requiresApproval: (id) => toolRuntime?.registry.get(id)?.requiresApproval === true,
      definitions: (toolIds) => toolIds.flatMap((id) => {
        try {
          const tool = toolRuntime?.registry.get(id);
          if (!tool) return [];
          const schema = z.toJSONSchema(tool.inputSchema) as Record<string, unknown>;
          return [{ name: id, description: tool.description, inputSchema: schema }];
        } catch { return []; }
      }),
    });
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
  });
}

app.on('before-quit', () => {
  // Cooperative stop before the database closes; in-flight effects remain unknown.
  toolRuntime?.cancelAll();
  databaseManager?.close();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
