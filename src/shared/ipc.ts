import { z } from 'zod';
import { resultSchema, type Result } from './result.js';
import {
  agentDefinitionSchema, agentDraftSchema, agentUpdateRequestSchema, agentDeleteRequestSchema, agentListRequestSchema, type AgentDefinition, type AgentPage,
  agentHistoryRequestSchema, type AgentHistoryPage,
} from './agent-definition.js';
import {
  modelConfigDraftSchema, modelConfigListRequestSchema, modelConfigUpdateRequestSchema,
  modelConfigDeleteRequestSchema, publicModelConfigSchema,
  type PublicModelConfig, type PublicModelConfigPage,
} from './model-config.js';
import { configurationIdSchema } from './configuration-fields.js';
import {
  appSettingsSchema, appSettingsUpdateRequestSchema,
  type AppSettings,
} from './app-settings.js';
import {
  providerConnectionTestRequestSchema, providerConnectionTestResultSchema,
  modelCredentialSaveRequestSchema, modelCredentialDeleteRequestSchema,
  modelCredentialResultSchema,
  type ProviderConnectionTestResult, type ModelCredentialResult,
} from './model-provider.js';
import {
  modelInvocationIpcRequestSchema, modelInvocationResultSchema,
  modelInvocationCancelRequestSchema,
  type ModelInvocationResult,
} from './model-invocation.js';
import {
  runListRequestSchema, runPageSchema, runDetailSchema,
  type RunPage, type RunDetail, runStartRequestSchema, runRuntimeResultSchema,
  runCancelRequestSchema, runToolRequestSchema, runResumeRequestSchema,
  runResumeModelRequestSchema, approvalRunRequestSchema, approvalRunResultSchema,
  type RunRuntimeResult, type ApprovalRunResult,
} from './run.js';
import {
  approvalListRequestSchema, approvalPublicSchema, approvalResolveRequestSchema,
  type ApprovalPublic,
} from './approval.js';
import {
  permissionGrantViewSchema, permissionGrantEventSchema, permissionListRequestSchema,
  permissionSetRequestSchema, permissionEventsRequestSchema,
  toolStageSetRequestSchema, toolStageViewSchema,
  type PermissionGrantEvent, type PermissionGrantView, type ToolStageView,
} from './permission.js';
export { appSettingsSchema } from './app-settings.js';

export const APP_GET_INFO = 'app:get-info';
export const appInfoRequestSchema = z.tuple([]);

export const appInfoSchema = z.strictObject({
  name: z.string().min(1).max(100),
  version: z.string().min(1).max(30),
});

export type AppInfo = z.infer<typeof appInfoSchema>;
export const appInfoResultSchema = resultSchema(appInfoSchema);
export const AGENT_LIST = 'agent:list';
export const AGENT_GET = 'agent:get';
export const AGENT_HISTORY = 'agent:history';
export const AGENT_CREATE = 'agent:create';
export const AGENT_UPDATE = 'agent:update';
export const AGENT_DELETE = 'agent:delete';
export const agentListIpcRequestSchema = z.tuple([agentListRequestSchema]);
export const agentGetIpcRequestSchema = z.tuple([z.string().uuid()]);
export const agentPageSchema = z.strictObject({
  items: z.array(agentDefinitionSchema).max(20),
  nextAfterId: z.string().uuid().optional(),
});
export const agentListResultSchema = resultSchema(agentPageSchema);
export const agentGetResultSchema = resultSchema(agentDefinitionSchema);
export const agentHistoryIpcRequestSchema = z.tuple([agentHistoryRequestSchema]);
export const agentHistoryPageSchema = z.strictObject({
  items: z.array(z.strictObject({
    agentId: z.string().uuid(),
    version: z.number().int().min(1),
    definition: agentDefinitionSchema,
  })).max(20),
  nextAfterVersion: z.number().int().min(1).optional(),
});
export const agentHistoryResultSchema = resultSchema(agentHistoryPageSchema);
export const agentCreateIpcRequestSchema = z.tuple([agentDraftSchema]);
export const agentUpdateIpcRequestSchema = z.tuple([agentUpdateRequestSchema]);
export const agentWriteResultSchema = resultSchema(agentDefinitionSchema);
export const agentDeleteIpcRequestSchema = z.tuple([agentDeleteRequestSchema]);
export const agentDeleteResultSchema = resultSchema(z.null());
export const MODEL_LIST = 'model:list';
export const modelListIpcRequestSchema = z.tuple([modelConfigListRequestSchema]);
export const modelPageSchema = z.strictObject({
  items: z.array(publicModelConfigSchema).max(100),
  nextAfterId: z.string().uuid().optional(),
});
export const modelListResultSchema = resultSchema(modelPageSchema);
export const MODEL_CREATE = 'model:create';
export const MODEL_UPDATE = 'model:update';
export const MODEL_DELETE = 'model:delete';
export const modelCreateIpcRequestSchema = z.tuple([modelConfigDraftSchema]);
export const modelUpdateIpcRequestSchema = z.tuple([modelConfigUpdateRequestSchema]);
export const modelWriteResultSchema = resultSchema(publicModelConfigSchema);
export const modelDeleteIpcRequestSchema = z.tuple([modelConfigDeleteRequestSchema]);
export const modelDeletePayloadSchema = z.strictObject({ id: configurationIdSchema });
export const modelDeleteResultSchema = resultSchema(modelDeletePayloadSchema);
export type ModelDeletePayload = z.infer<typeof modelDeletePayloadSchema>;
export const CREDENTIAL_SAVE = 'credential:save';
export const CREDENTIAL_DELETE = 'credential:delete';
export const credentialSaveIpcRequestSchema = z.tuple([modelCredentialSaveRequestSchema]);
export const credentialDeleteIpcRequestSchema = z.tuple([modelCredentialDeleteRequestSchema]);
export const credentialResultSchema = resultSchema(modelCredentialResultSchema);
export const SETTINGS_GET = 'settings:get';
export const SETTINGS_INIT = 'settings:init';
export const SETTINGS_UPDATE = 'settings:update';
export const settingsGetResultSchema = resultSchema(appSettingsSchema);
export const settingsUpdateIpcRequestSchema = z.tuple([appSettingsUpdateRequestSchema]);
export const settingsUpdateResultSchema = resultSchema(appSettingsSchema);
export const PROVIDER_TEST_CONNECTION = 'provider:test-connection';
export const PROVIDER_CANCEL_TEST = 'provider:cancel-test';
export const providerConnectionTestIpcRequestSchema = z.tuple([providerConnectionTestRequestSchema]);
export const providerConnectionTestIpcResultSchema = resultSchema(providerConnectionTestResultSchema);
export const providerConnectionCancelIpcRequestSchema = z.tuple([providerConnectionTestRequestSchema]);
export const providerConnectionCancelIpcResultSchema = resultSchema(z.null());
export const MODEL_INVOKE = 'model:invoke';
export const MODEL_CANCEL_INVOCATION = 'model:cancel-invocation';
export const modelInvokeIpcRequestSchema = z.tuple([modelInvocationIpcRequestSchema]);
export const modelInvokeIpcResultSchema = resultSchema(modelInvocationResultSchema);
export const modelInvocationCancelIpcRequestSchema = z.tuple([
  modelInvocationCancelRequestSchema,
]);
export const modelInvocationCancelIpcResultSchema = resultSchema(z.null());
export const APPROVAL_LIST = 'approval:list';
export const APPROVAL_RESOLVE = 'approval:resolve';
export const APPROVAL_RUN = 'approval:run';
export const PERMISSION_LIST = 'permission:list';
export const PERMISSION_SET = 'permission:set';
export const PERMISSION_EVENTS = 'permission:events';
export const TOOL_STAGE_GET = 'tool:stage:get';
export const TOOL_STAGE_SET = 'tool:stage:set';
export const permissionListIpcRequestSchema = z.tuple([permissionListRequestSchema]);
export const permissionListResultSchema = resultSchema(permissionGrantViewSchema);
export const permissionSetIpcRequestSchema = z.tuple([permissionSetRequestSchema]);
export const permissionSetResultSchema = resultSchema(permissionGrantViewSchema);
export const permissionEventsIpcRequestSchema = z.tuple([permissionEventsRequestSchema]);
export const permissionEventsResultSchema = resultSchema(z.array(permissionGrantEventSchema).max(50));
export const toolStageGetIpcRequestSchema = z.tuple([]);
export const toolStageGetResultSchema = resultSchema(toolStageViewSchema);
export const toolStageSetIpcRequestSchema = z.tuple([toolStageSetRequestSchema]);
export const toolStageSetResultSchema = resultSchema(toolStageViewSchema);
export const approvalListIpcRequestSchema = z.tuple([approvalListRequestSchema]);
export const approvalListResultSchema = resultSchema(z.array(approvalPublicSchema).max(50));
export const approvalResolveIpcRequestSchema = z.tuple([approvalResolveRequestSchema]);
export const approvalResolveResultSchema = resultSchema(approvalPublicSchema);
export const approvalRunIpcRequestSchema = z.tuple([approvalRunRequestSchema]);
export const approvalRunIpcResultSchema = resultSchema(approvalRunResultSchema);

export const RUN_START = 'run:start';
export const RUN_CANCEL = 'run:cancel';
export const runStartIpcRequestSchema = z.tuple([runStartRequestSchema]);
export const runStartIpcResultSchema = resultSchema(runRuntimeResultSchema);
export const runCancelIpcRequestSchema = z.tuple([runCancelRequestSchema]);
export const runCancelResultSchema = resultSchema(z.strictObject({ cancelled: z.boolean() }));
export const RUN_TOOL = 'run:tool';
export const RUN_RESUME = 'run:resume';
export const runToolIpcRequestSchema = z.tuple([runToolRequestSchema]);
export const runToolIpcResultSchema = resultSchema(runRuntimeResultSchema);
export const runResumeIpcRequestSchema = z.tuple([runResumeRequestSchema]);
export const runResumeIpcResultSchema = resultSchema(runRuntimeResultSchema);
export const RUN_RESUME_MODEL = 'run:resume-model';
export const runResumeModelIpcRequestSchema = z.tuple([runResumeModelRequestSchema]);
export const runResumeModelIpcResultSchema = resultSchema(runRuntimeResultSchema);
export const RUN_LIST = 'run:list';
export const RUN_GET = 'run:get';
export const runListIpcRequestSchema = z.tuple([runListRequestSchema]);
export const runListResultSchema = resultSchema(runPageSchema);
export const runGetIpcRequestSchema = z.tuple([z.uuid()]);
export const runDetailResultSchema = resultSchema(runDetailSchema);

export const TOOL_LIST = 'tool:list';
export const TOOL_EXECUTE = 'tool:execute';
export const TOOL_CANCEL = 'tool:cancel';
export const toolRiskLevelSchema = z.enum(['low', 'medium', 'high', 'critical']);
export const toolCatalogEntrySchema = z.strictObject({
  id: z.string().regex(/^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/).max(100),
  name: z.string().trim().min(1).max(500),
  description: z.string().trim().min(1).max(500),
  riskLevel: toolRiskLevelSchema,
  requiredPermissions: z.array(z.string().trim().min(1).max(100)).max(32),
  requiresApproval: z.boolean(),
  enabled: z.boolean(),
});
export const toolCatalogSchema = z.array(toolCatalogEntrySchema).max(100);
export const toolListIpcRequestSchema = z.tuple([]);
export const toolListResultSchema = resultSchema(toolCatalogSchema);
export const toolExecuteIpcRequestSchema = z.tuple([z.strictObject({
  toolId: z.string().regex(/^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/).max(100),
  input: z.unknown(),
  requestId: z.uuid().optional(),
  timeoutMs: z.number().int().min(1).max(300_000).optional(),
})]);
export const toolExecutionResultSchema = z.strictObject({
  status: z.enum(['succeeded', 'awaiting_approval', 'denied', 'invalid', 'failed']),
  requestId: z.uuid(),
  reason: z.string().max(100).optional(),
  data: z.unknown().optional(),
  replayed: z.literal(true).optional(),
  approvalId: z.uuid().optional(),
  externalOutcome: z.enum(['not_started', 'unknown']),
  auditStatus: z.literal('unavailable').optional(),
  executionCompleted: z.boolean().optional(),
  journalStatus: z.enum(['not_configured', 'committed', 'failed', 'unknown']).optional(),
});
export const toolExecuteIpcResultSchema = resultSchema(toolExecutionResultSchema);
export const toolCancelStatusSchema = z.enum(['cancelled', 'already_cancelled', 'not_found']);
export const toolCancelPayloadSchema = z.strictObject({ status: toolCancelStatusSchema });
export const toolCancelIpcRequestSchema = z.tuple([z.strictObject({ requestId: z.uuid() })]);
export const toolCancelIpcResultSchema = resultSchema(toolCancelPayloadSchema);

export type ToolCatalogEntry = z.infer<typeof toolCatalogEntrySchema>;
export type ToolExecutionResult = z.infer<typeof toolExecutionResultSchema>;
export type ToolCancelStatus = z.infer<typeof toolCancelStatusSchema>;
export type ToolCancelPayload = z.infer<typeof toolCancelPayloadSchema>;

export interface AetherAPI {
  getAppInfo: () => Promise<Result<AppInfo>>;
  listAgents: (request: unknown) => Promise<Result<AgentPage>>;
  getAgent: (id: unknown) => Promise<Result<AgentDefinition>>;
  listAgentHistory: (request: unknown) => Promise<Result<AgentHistoryPage>>;
  createAgent: (draft: unknown) => Promise<Result<AgentDefinition>>;
  updateAgent: (request: unknown) => Promise<Result<AgentDefinition>>;
  deleteAgent: (request: unknown) => Promise<Result<null>>;
  listModels: (request: unknown) => Promise<Result<PublicModelConfigPage>>;
  createModel: (draft: unknown) => Promise<Result<PublicModelConfig>>;
  updateModel: (request: unknown) => Promise<Result<PublicModelConfig>>;
  deleteModel: (request: unknown) => Promise<Result<ModelDeletePayload>>;
  saveModelCredential: (request: unknown) => Promise<Result<ModelCredentialResult>>;
  deleteModelCredential: (request: unknown) => Promise<Result<ModelCredentialResult>>;
  getSettings: () => Promise<Result<AppSettings>>;
  initializeSettings: () => Promise<Result<AppSettings>>;
  updateSettings: (request: unknown) => Promise<Result<AppSettings>>;
  testProviderConnection: (request: unknown) => Promise<Result<ProviderConnectionTestResult>>;
  cancelProviderConnection: (request: unknown) => Promise<Result<null>>;
  invokeModel: (request: unknown) => Promise<Result<ModelInvocationResult>>;
  cancelModelInvocation: (request: unknown) => Promise<Result<null>>;
  listTools: () => Promise<Result<ToolCatalogEntry[]>>;
  executeTool: (request: unknown) => Promise<Result<ToolExecutionResult>>;
  cancelTool: (request: unknown) => Promise<Result<ToolCancelPayload>>;
  startRun: (request: unknown) => Promise<Result<RunRuntimeResult>>;
  cancelRun: (request: unknown) => Promise<Result<{ cancelled: boolean }>>;
  startToolRun: (request: unknown) => Promise<Result<RunRuntimeResult>>;
  resumeToolRun: (request: unknown) => Promise<Result<RunRuntimeResult>>;
  resumeModelRun: (request: unknown) => Promise<Result<RunRuntimeResult>>;
  listRuns: (request: unknown) => Promise<Result<RunPage>>;
  getRun: (id: unknown) => Promise<Result<RunDetail>>;
  listApprovals: (request: unknown) => Promise<Result<ApprovalPublic[]>>;
  resolveApproval: (request: unknown) => Promise<Result<ApprovalPublic>>;
  findApprovalRun: (request: unknown) => Promise<Result<ApprovalRunResult>>;
  listAgentPermissions: (request: unknown) => Promise<Result<PermissionGrantView>>;
  setAgentPermission: (request: unknown) => Promise<Result<PermissionGrantView>>;
  listAgentPermissionEvents: (request: unknown) => Promise<Result<PermissionGrantEvent[]>>;
  getToolStage: () => Promise<Result<ToolStageView>>;
  setToolStage: (request: unknown) => Promise<Result<ToolStageView>>;
}
