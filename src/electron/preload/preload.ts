import { contextBridge, ipcRenderer } from 'electron';
import {
  APP_GET_INFO, appInfoRequestSchema, appInfoResultSchema, AGENT_LIST, AGENT_GET,
  AGENT_HISTORY, AGENT_CREATE, AGENT_UPDATE, AGENT_DELETE,
  MODEL_LIST, MODEL_CREATE, MODEL_UPDATE, MODEL_DELETE,
  agentListIpcRequestSchema, agentListResultSchema, agentGetIpcRequestSchema,
  agentGetResultSchema, agentHistoryIpcRequestSchema, agentHistoryResultSchema,
  agentCreateIpcRequestSchema, agentUpdateIpcRequestSchema, agentWriteResultSchema,
  agentDeleteIpcRequestSchema, agentDeleteResultSchema,
  modelListIpcRequestSchema, modelListResultSchema, modelCreateIpcRequestSchema,
  modelUpdateIpcRequestSchema, modelWriteResultSchema, modelDeleteIpcRequestSchema,
  modelDeleteResultSchema, CREDENTIAL_SAVE, CREDENTIAL_DELETE,
  credentialSaveIpcRequestSchema, credentialDeleteIpcRequestSchema, credentialResultSchema,
  type AetherAPI,
  SETTINGS_GET, SETTINGS_INIT, SETTINGS_UPDATE, settingsGetResultSchema,
  settingsUpdateIpcRequestSchema, settingsUpdateResultSchema,
  PROVIDER_TEST_CONNECTION, PROVIDER_CANCEL_TEST,
  providerConnectionTestIpcRequestSchema, providerConnectionTestIpcResultSchema,
  providerConnectionCancelIpcRequestSchema, providerConnectionCancelIpcResultSchema,
  MODEL_INVOKE, MODEL_CANCEL_INVOCATION, modelInvokeIpcRequestSchema,
  modelInvokeIpcResultSchema, modelInvocationCancelIpcRequestSchema,
  modelInvocationCancelIpcResultSchema,
  TOOL_LIST, TOOL_EXECUTE, TOOL_CANCEL, toolListResultSchema,
  RUN_START, RUN_CANCEL, RUN_TOOL, RUN_RESUME, RUN_RESUME_MODEL,
  runStartIpcRequestSchema, runStartIpcResultSchema, runToolIpcRequestSchema, runToolIpcResultSchema,
  runResumeIpcRequestSchema, runResumeIpcResultSchema,
  runResumeModelIpcRequestSchema, runResumeModelIpcResultSchema,
  runCancelIpcRequestSchema, runCancelResultSchema,
  RUN_LIST, RUN_GET, runListIpcRequestSchema, runListResultSchema,
  APPROVAL_LIST, APPROVAL_RESOLVE, APPROVAL_RUN,
  approvalListIpcRequestSchema, approvalListResultSchema,
  approvalResolveIpcRequestSchema, approvalResolveResultSchema,
  approvalRunIpcRequestSchema, approvalRunIpcResultSchema,
  runGetIpcRequestSchema, runDetailResultSchema,
  toolExecuteIpcRequestSchema, toolExecuteIpcResultSchema,
  toolCancelIpcRequestSchema, toolCancelIpcResultSchema,
  PERMISSION_LIST, PERMISSION_SET, PERMISSION_EVENTS, TOOL_STAGE_GET, TOOL_STAGE_SET,
  permissionListIpcRequestSchema, permissionListResultSchema,
  permissionSetIpcRequestSchema, permissionSetResultSchema,
  permissionEventsIpcRequestSchema, permissionEventsResultSchema,
  toolStageGetResultSchema,
  toolStageSetIpcRequestSchema, toolStageSetResultSchema,
} from '../../shared/ipc.js';
import { failure } from '../../shared/result.js';

contextBridge.exposeInMainWorld('aether', {
  getAppInfo: async (...args: unknown[]) => {
    if (!appInfoRequestSchema.safeParse(args).success) return failure('VALIDATION_ERROR');
    let payload: unknown;
    try {
      payload = await ipcRenderer.invoke(APP_GET_INFO);
    } catch {
      return failure('IPC_UNAVAILABLE');
    }
    const result = appInfoResultSchema.safeParse(payload);
    return result.success ? result.data : failure('INVALID_RESPONSE');
  },
  listAgents: async (request: unknown) => {
    const args = [request];
    if (!agentListIpcRequestSchema.safeParse(args).success) return failure('VALIDATION_ERROR');
    let payload: unknown;
    try { payload = await ipcRenderer.invoke(AGENT_LIST, request); }
    catch { return failure('IPC_UNAVAILABLE'); }
    const result = agentListResultSchema.safeParse(payload);
    return result.success ? result.data : failure('INVALID_RESPONSE');
  },
  getAgent: async (id: unknown) => {
    const args = [id];
    if (!agentGetIpcRequestSchema.safeParse(args).success) return failure('VALIDATION_ERROR');
    let payload: unknown;
    try { payload = await ipcRenderer.invoke(AGENT_GET, id); }
    catch { return failure('IPC_UNAVAILABLE'); }
    const result = agentGetResultSchema.safeParse(payload);
    return result.success ? result.data : failure('INVALID_RESPONSE');
  },
  listAgentHistory: async (request: unknown) => {
    const args = [request];
    if (!agentHistoryIpcRequestSchema.safeParse(args).success) return failure('VALIDATION_ERROR');
    let payload: unknown;
    try { payload = await ipcRenderer.invoke(AGENT_HISTORY, request); }
    catch { return failure('IPC_UNAVAILABLE'); }
    const result = agentHistoryResultSchema.safeParse(payload);
    return result.success ? result.data : failure('INVALID_RESPONSE');
  },
  createAgent: async (draft: unknown) => {
    if (!agentCreateIpcRequestSchema.safeParse([draft]).success) return failure('VALIDATION_ERROR');
    let payload: unknown;
    try { payload = await ipcRenderer.invoke(AGENT_CREATE, draft); } catch { return failure('IPC_UNAVAILABLE'); }
    const result = agentWriteResultSchema.safeParse(payload);
    return result.success ? result.data : failure('INVALID_RESPONSE');
  },
  updateAgent: async (request: unknown) => {
    if (!agentUpdateIpcRequestSchema.safeParse([request]).success) return failure('VALIDATION_ERROR');
    let payload: unknown;
    try { payload = await ipcRenderer.invoke(AGENT_UPDATE, request); } catch { return failure('IPC_UNAVAILABLE'); }
    const result = agentWriteResultSchema.safeParse(payload);
    return result.success ? result.data : failure('INVALID_RESPONSE');
  },
  deleteAgent: async (request: unknown) => {
    if (!agentDeleteIpcRequestSchema.safeParse([request]).success) return failure('VALIDATION_ERROR');
    let payload: unknown;
    try { payload = await ipcRenderer.invoke(AGENT_DELETE, request); } catch { return failure('IPC_UNAVAILABLE'); }
    const result = agentDeleteResultSchema.safeParse(payload);
    return result.success ? result.data : failure('INVALID_RESPONSE');
  },
  listModels: async (request: unknown) => {
    const args = [request];
    if (!modelListIpcRequestSchema.safeParse(args).success) return failure('VALIDATION_ERROR');
    let payload: unknown;
    try { payload = await ipcRenderer.invoke(MODEL_LIST, request); }
    catch { return failure('IPC_UNAVAILABLE'); }
    const result = modelListResultSchema.safeParse(payload);
    return result.success ? result.data : failure('INVALID_RESPONSE');
  },
  createModel: async (draft: unknown) => {
    if (!modelCreateIpcRequestSchema.safeParse([draft]).success) return failure('VALIDATION_ERROR');
    let payload: unknown;
    try { payload = await ipcRenderer.invoke(MODEL_CREATE, draft); } catch { return failure('IPC_UNAVAILABLE'); }
    const result = modelWriteResultSchema.safeParse(payload);
    return result.success ? result.data : failure('INVALID_RESPONSE');
  },
  updateModel: async (request: unknown) => {
    if (!modelUpdateIpcRequestSchema.safeParse([request]).success) return failure('VALIDATION_ERROR');
    let payload: unknown;
    try { payload = await ipcRenderer.invoke(MODEL_UPDATE, request); } catch { return failure('IPC_UNAVAILABLE'); }
    const result = modelWriteResultSchema.safeParse(payload);
    return result.success ? result.data : failure('INVALID_RESPONSE');
  },
  deleteModel: async (request: unknown) => {
    if (!modelDeleteIpcRequestSchema.safeParse([request]).success) return failure('VALIDATION_ERROR');
    let payload: unknown;
    try { payload = await ipcRenderer.invoke(MODEL_DELETE, request); } catch { return failure('IPC_UNAVAILABLE'); }
    const result = modelDeleteResultSchema.safeParse(payload);
    return result.success ? result.data : failure('INVALID_RESPONSE');
  },
  saveModelCredential: async (request: unknown) => {
    if (!credentialSaveIpcRequestSchema.safeParse([request]).success) return failure('VALIDATION_ERROR');
    let payload: unknown;
    try { payload = await ipcRenderer.invoke(CREDENTIAL_SAVE, request); }
    catch { return failure('IPC_UNAVAILABLE'); }
    const result = credentialResultSchema.safeParse(payload);
    return result.success ? result.data : failure('INVALID_RESPONSE');
  },
  deleteModelCredential: async (request: unknown) => {
    if (!credentialDeleteIpcRequestSchema.safeParse([request]).success) return failure('VALIDATION_ERROR');
    let payload: unknown;
    try { payload = await ipcRenderer.invoke(CREDENTIAL_DELETE, request); }
    catch { return failure('IPC_UNAVAILABLE'); }
    const result = credentialResultSchema.safeParse(payload);
    return result.success ? result.data : failure('INVALID_RESPONSE');
  },
  getSettings: async () => {
    let payload: unknown;
    try { payload = await ipcRenderer.invoke(SETTINGS_GET); }
    catch { return failure('IPC_UNAVAILABLE'); }
    const result = settingsGetResultSchema.safeParse(payload);
    return result.success ? result.data : failure('INVALID_RESPONSE');
  },
  initializeSettings: async () => {
    let payload: unknown;
    try { payload = await ipcRenderer.invoke(SETTINGS_INIT); }
    catch { return failure('IPC_UNAVAILABLE'); }
    const result = settingsGetResultSchema.safeParse(payload);
    return result.success ? result.data : failure('INVALID_RESPONSE');
  },
  updateSettings: async (request: unknown) => {
    const args = [request];
    if (!settingsUpdateIpcRequestSchema.safeParse(args).success) return failure('VALIDATION_ERROR');
    let payload: unknown;
    try { payload = await ipcRenderer.invoke(SETTINGS_UPDATE, request); }
    catch { return failure('IPC_UNAVAILABLE'); }
    const result = settingsUpdateResultSchema.safeParse(payload);
    return result.success ? result.data : failure('INVALID_RESPONSE');
  },
  testProviderConnection: async (request: unknown) => {
    const args = [request];
    if (!providerConnectionTestIpcRequestSchema.safeParse(args).success)
      return failure('VALIDATION_ERROR');
    let payload: unknown;
    try { payload = await ipcRenderer.invoke(PROVIDER_TEST_CONNECTION, request); }
    catch { return failure('IPC_UNAVAILABLE'); }
    const result = providerConnectionTestIpcResultSchema.safeParse(payload);
    return result.success ? result.data : failure('INVALID_RESPONSE');
  },
  cancelProviderConnection: async (request: unknown) => {
    const args = [request];
    if (!providerConnectionCancelIpcRequestSchema.safeParse(args).success)
      return failure('VALIDATION_ERROR');
    let payload: unknown;
    try { payload = await ipcRenderer.invoke(PROVIDER_CANCEL_TEST, request); }
    catch { return failure('IPC_UNAVAILABLE'); }
    const result = providerConnectionCancelIpcResultSchema.safeParse(payload);
    return result.success ? result.data : failure('INVALID_RESPONSE');
  },
  invokeModel: async (request: unknown) => {
    const args = [request];
    if (!modelInvokeIpcRequestSchema.safeParse(args).success)
      return failure('VALIDATION_ERROR');
    let payload: unknown;
    try { payload = await ipcRenderer.invoke(MODEL_INVOKE, request); }
    catch { return failure('IPC_UNAVAILABLE'); }
    const result = modelInvokeIpcResultSchema.safeParse(payload);
    return result.success ? result.data : failure('INVALID_RESPONSE');
  },
  cancelModelInvocation: async (request: unknown) => {
    const args = [request];
    if (!modelInvocationCancelIpcRequestSchema.safeParse(args).success)
      return failure('VALIDATION_ERROR');
    let payload: unknown;
    try { payload = await ipcRenderer.invoke(MODEL_CANCEL_INVOCATION, request); }
    catch { return failure('IPC_UNAVAILABLE'); }
    const result = modelInvocationCancelIpcResultSchema.safeParse(payload);
    return result.success ? result.data : failure('INVALID_RESPONSE');
  },
  listTools: async () => {
    let payload: unknown;
    try { payload = await ipcRenderer.invoke(TOOL_LIST); }
    catch { return failure('IPC_UNAVAILABLE'); }
    const result = toolListResultSchema.safeParse(payload);
    return result.success ? result.data : failure('INVALID_RESPONSE');
  },
  executeTool: async (request: unknown) => {
    const args = [request];
    if (!toolExecuteIpcRequestSchema.safeParse(args).success) return failure('VALIDATION_ERROR');
    let payload: unknown;
    try { payload = await ipcRenderer.invoke(TOOL_EXECUTE, request); }
    catch { return failure('IPC_UNAVAILABLE'); }
    const result = toolExecuteIpcResultSchema.safeParse(payload);
    return result.success ? result.data : failure('INVALID_RESPONSE');
  },
  cancelTool: async (request: unknown) => {
    const args = [request];
    if (!toolCancelIpcRequestSchema.safeParse(args).success) return failure('VALIDATION_ERROR');
    let payload: unknown;
    try { payload = await ipcRenderer.invoke(TOOL_CANCEL, request); }
    catch { return failure('IPC_UNAVAILABLE'); }
    const result = toolCancelIpcResultSchema.safeParse(payload);
    return result.success ? result.data : failure('INVALID_RESPONSE');
  },
  listRuns: async (request: unknown) => {
    if (!runListIpcRequestSchema.safeParse([request]).success) return failure('VALIDATION_ERROR');
    let payload: unknown;
    try { payload = await ipcRenderer.invoke(RUN_LIST, request); }
    catch { return failure('IPC_UNAVAILABLE'); }
    const result = runListResultSchema.safeParse(payload);
    return result.success ? result.data : failure('INVALID_RESPONSE');
  },
  getRun: async (id: unknown) => {
    if (!runGetIpcRequestSchema.safeParse([id]).success) return failure('VALIDATION_ERROR');
    let payload: unknown;
    try { payload = await ipcRenderer.invoke(RUN_GET, id); }
    catch { return failure('IPC_UNAVAILABLE'); }
    const result = runDetailResultSchema.safeParse(payload);
    return result.success ? result.data : failure('INVALID_RESPONSE');
  },
  listApprovals: async (request: unknown) => {
    if (!approvalListIpcRequestSchema.safeParse([request]).success) return failure('VALIDATION_ERROR');
    let payload: unknown;
    try { payload = await ipcRenderer.invoke(APPROVAL_LIST, request); }
    catch { return failure('IPC_UNAVAILABLE'); }
    const result = approvalListResultSchema.safeParse(payload);
    return result.success ? result.data : failure('INVALID_RESPONSE');
  },
  resolveApproval: async (request: unknown) => {
    if (!approvalResolveIpcRequestSchema.safeParse([request]).success) return failure('VALIDATION_ERROR');
    let payload: unknown;
    try { payload = await ipcRenderer.invoke(APPROVAL_RESOLVE, request); }
    catch { return failure('IPC_UNAVAILABLE'); }
    const result = approvalResolveResultSchema.safeParse(payload);
    return result.success ? result.data : failure('INVALID_RESPONSE');
  },
  findApprovalRun: async (request: unknown) => {
    if (!approvalRunIpcRequestSchema.safeParse([request]).success) return failure('VALIDATION_ERROR');
    let payload: unknown;
    try { payload = await ipcRenderer.invoke(APPROVAL_RUN, request); }
    catch { return failure('IPC_UNAVAILABLE'); }
    const result = approvalRunIpcResultSchema.safeParse(payload);
    return result.success ? result.data : failure('INVALID_RESPONSE');
  },
  startRun: async (request: unknown) => {
    if (!runStartIpcRequestSchema.safeParse([request]).success) return failure('VALIDATION_ERROR');
    let payload: unknown;
    try { payload = await ipcRenderer.invoke(RUN_START, request); }
    catch { return failure('IPC_UNAVAILABLE'); }
    const result = runStartIpcResultSchema.safeParse(payload);
    return result.success ? result.data : failure('INVALID_RESPONSE');
  },
  cancelRun: async (request: unknown) => {
    if (!runCancelIpcRequestSchema.safeParse([request]).success) return failure('VALIDATION_ERROR');
    let payload: unknown;
    try { payload = await ipcRenderer.invoke(RUN_CANCEL, request); }
    catch { return failure('IPC_UNAVAILABLE'); }
    const result = runCancelResultSchema.safeParse(payload);
    return result.success ? result.data : failure('INVALID_RESPONSE');
  },
  startToolRun: async (request: unknown) => {
    if (!runToolIpcRequestSchema.safeParse([request]).success) return failure('VALIDATION_ERROR');
    let payload: unknown;
    try { payload = await ipcRenderer.invoke(RUN_TOOL, request); }
    catch { return failure('IPC_UNAVAILABLE'); }
    const result = runToolIpcResultSchema.safeParse(payload);
    return result.success ? result.data : failure('INVALID_RESPONSE');
  },
  resumeToolRun: async (request: unknown) => {
    if (!runResumeIpcRequestSchema.safeParse([request]).success) return failure('VALIDATION_ERROR');
    let payload: unknown;
    try { payload = await ipcRenderer.invoke(RUN_RESUME, request); }
    catch { return failure('IPC_UNAVAILABLE'); }
    const result = runResumeIpcResultSchema.safeParse(payload);
    return result.success ? result.data : failure('INVALID_RESPONSE');
  },
  resumeModelRun: async (request: unknown) => {
    if (!runResumeModelIpcRequestSchema.safeParse([request]).success) return failure('VALIDATION_ERROR');
    let payload: unknown;
    try { payload = await ipcRenderer.invoke(RUN_RESUME_MODEL, request); }
    catch { return failure('IPC_UNAVAILABLE'); }
    const result = runResumeModelIpcResultSchema.safeParse(payload);
    return result.success ? result.data : failure('INVALID_RESPONSE');
  },
  listAgentPermissions: async (request: unknown) => {
    if (!permissionListIpcRequestSchema.safeParse([request]).success) return failure('VALIDATION_ERROR');
    let payload: unknown;
    try { payload = await ipcRenderer.invoke(PERMISSION_LIST, request); }
    catch { return failure('IPC_UNAVAILABLE'); }
    const result = permissionListResultSchema.safeParse(payload);
    return result.success ? result.data : failure('INVALID_RESPONSE');
  },
  setAgentPermission: async (request: unknown) => {
    if (!permissionSetIpcRequestSchema.safeParse([request]).success) return failure('VALIDATION_ERROR');
    let payload: unknown;
    try { payload = await ipcRenderer.invoke(PERMISSION_SET, request); }
    catch { return failure('IPC_UNAVAILABLE'); }
    const result = permissionSetResultSchema.safeParse(payload);
    return result.success ? result.data : failure('INVALID_RESPONSE');
  },
  getToolStage: async () => {
    let payload: unknown;
    try { payload = await ipcRenderer.invoke(TOOL_STAGE_GET); }
    catch { return failure('IPC_UNAVAILABLE'); }
    const result = toolStageGetResultSchema.safeParse(payload);
    return result.success ? result.data : failure('INVALID_RESPONSE');
  },
  listAgentPermissionEvents: async (request: unknown) => {
    if (!permissionEventsIpcRequestSchema.safeParse([request]).success) return failure('VALIDATION_ERROR');
    let payload: unknown;
    try { payload = await ipcRenderer.invoke(PERMISSION_EVENTS, request); }
    catch { return failure('IPC_UNAVAILABLE'); }
    const result = permissionEventsResultSchema.safeParse(payload);
    return result.success ? result.data : failure('INVALID_RESPONSE');
  },
  setToolStage: async (request: unknown) => {
    if (!toolStageSetIpcRequestSchema.safeParse([request]).success) return failure('VALIDATION_ERROR');
    let payload: unknown;
    try { payload = await ipcRenderer.invoke(TOOL_STAGE_SET, request); }
    catch { return failure('IPC_UNAVAILABLE'); }
    const result = toolStageSetResultSchema.safeParse(payload);
    return result.success ? result.data : failure('INVALID_RESPONSE');
  },
} satisfies AetherAPI);
