/**
 * Presentation-only zh-CN layer for the existing prototype.
 *
 * The UI was written with English source strings before localization was
 * requested. This adapter translates exact text nodes and accessibility/text
 * attributes at the render boundary; it never changes business state, input
 * values or stored data. A future key-based i18n migration can replace it.
 */

const EXACT: Record<string, string> = {
  // Shell / navigation
  'Skip to content': '跳至主要内容',
  'AGENT STUDIO': '智能体工作室',
  'Personal workspace': '个人工作区',
  'Local UI prototype': '本地界面原型',
  WORKSPACE: '工作区',
  'Prototype build': '原型构建',
  'Version unavailable': '版本不可用',
  'No services connected': '未连接任何服务',
  'UI prototype': '界面原型',
  'No runtime connected': '未连接运行时',
  'Main navigation': '主导航',
  Overview: '概览',
  Agents: '智能体',
  Runs: '运行',
  Models: '模型',
  Tools: '工具',
  Security: '安全',
  Settings: '设置',
  'AETHER / WORKSPACE': 'AETHER / 工作区',

  // Shared UI
  'Loading application details': '正在加载应用详情',
  'Application details could not be loaded.': '无法加载应用详情。',
  Retry: '重试',
  'Desktop details unavailable': '桌面详情不可用',
  'The desktop bridge is unavailable. Application version cannot be verified here.':
    '桌面桥接不可用，无法在此验证应用版本。',
  'Desktop settings unavailable': '桌面设置不可用',
  'Persistent settings require the desktop application.': '持久设置需要桌面应用。',

  // Overview
  'Aether Agent Studio': 'Aether 智能体工作室',
  'A focused workspace for agents, models and controlled execution.':
    '一个专注于智能体、模型与受控执行的工作区。',
  'Runtime not connected': '运行时未连接',
  'START WITH A CLEAR FOUNDATION': '从清晰的基础开始',
  'Your workspace, ready to take shape.': '你的工作区，已准备好成形。',
  'Agents and model connections are stored locally in this workspace. Run history appears after the runtime is implemented.':
    '智能体与模型连接存储在此工作区本地。运行时实现后，这里会显示运行历史。',
  'Explore Agents': '浏览智能体',
  'Planned workflow, runtime pending': '计划中的工作流，运行时待实现',
  Define: '定义',
  Connect: '连接',
  'PLANNED WORKFLOW / RUNTIME PENDING': '计划工作流 / 运行时待实现',
  'Workspace essentials': '工作区要点',
  'Your agents': '你的智能体',
  'Local data': '本地数据',
  'Agent definitions and version history are stored on this machine.':
    '智能体定义与版本历史存储在本机。',
  'Open Agents': '打开智能体',
  'Model connections': '模型连接',
  Configurable: '可配置',
  'Connect OpenAI-compatible and Ollama providers with stored credentials.':
    '连接 OpenAI 兼容与 Ollama 提供商，并保存凭据。',
  'Open Models': '打开模型',
  'Tools & permissions': '工具与权限',
  'Internal only': '仅内部',
  'Registry and policy services exist in the main process; no tool is wired to this interface.':
    '注册表与策略服务位于主进程；当前界面未接入任何工具。',
  'Open Tools': '打开工具',
  'Recent activity': '最近活动',
  'View Runs': '查看运行',
  'No run history connected': '未连接运行历史',
  'Run records will appear after the agent runtime is implemented.':
    '智能体运行时实现后，这里会显示运行记录。',

  // Runs
  'A record of execution, decisions and results.': '执行、决策与结果记录。',
  'No run records loaded': '未加载运行记录',
  'No runtime or history storage is connected. This prototype has not executed any tasks.':
    '未连接运行时或历史存储。此原型尚未执行任何任务。',

  // Security
  'Permissions belong to the system, not to a prompt.': '权限属于系统，而不属于提示词。',
  'Internal only · Not wired': '仅内部 · 未接入',
  'Planned security boundaries': '计划中的安全边界',
  'Policy, approval and audit services exist in the main process but are not connected to a runtime or this interface. These are design boundaries, not active protections.':
    '策略、审批与审计服务位于主进程，但尚未连接运行时或本界面。这些是设计边界，不是已生效的防护。',
  'Deny by default': '默认拒绝',
  'Future calls must pass the policy engine. Errors must never grant access.':
    '未来调用必须通过策略引擎。错误不得授予访问权限。',
  'Scoped file access': '限定文件访问',
  'Future operations must stay inside authorized directories.':
    '未来操作必须限制在授权目录内。',
  'Explicit approvals': '显式审批',
  'Future approvals must bind to a specific operation, target and scope.':
    '未来审批必须绑定到具体操作、目标与范围。',
  'Approval queue': '审批队列',
  'Approvals are not connected': '审批未连接',
  'The approval service and audit storage exist in the main process, but no approval queue is wired to this interface.':
    '审批服务与审计存储位于主进程，但本界面未接入审批队列。',
  'Review approvals': '查看审批',
  'Approval decisions and policy editing are unavailable in this prototype.':
    '此原型暂不提供审批决策与策略编辑。',

  // Settings
  'Make room for the way you work.': '为你的工作方式留出空间。',
  'Workspace saved': '工作区已保存',
  'Persistent settings status': '持久设置状态',
  Saving: '保存中',
  'Settings could not be saved. The current saved value was kept.':
    '设置保存失败，已保留当前保存值。',
  Interface: '界面',
  'Navigation density': '导航密度',
  'Saved to this desktop workspace.': '保存到此桌面工作区。',
  Comfortable: '舒适',
  Compact: '紧凑',
  'Reduce motion': '减少动效',
  'System reduced-motion preferences are always respected.':
    '始终遵循系统“减少动效”偏好。',
  Appearance: '外观',
  'Additional themes are not available yet.': '暂不提供其他主题。',
  'Graphite dark': '石墨深色',
  'Data & storage': '数据与存储',
  'Persistent settings are stored in the local workspace database. Backups and database management are not available yet.':
    '持久设置存储在本地工作区数据库。备份与数据库管理暂不可用。',
  'About Aether': '关于 Aether',
  'Build scope': '构建范围',
  Application: '应用',
  Version: '版本',

  // Tools
  'Explicit capabilities. Constrained access.': '明确的能力，受限的访问。',
  'Normalize text': '文本规范化',
  'Trims surrounding whitespace, collapses whitespace runs, and optionally lowercases bounded text. No files, network, model, shell, credentials, direct database writes, clipboard or subprocess access.':
    '去除首尾空白，折叠连续空白，并可选地将有界文本转为小写。不访问文件、网络、模型、Shell、凭据、数据库写入、剪贴板或子进程。',
  'Register tool': '注册工具',
  'No tools registered': '未注册工具',
  'The tool catalog is unavailable. No tool can be invoked from this interface.':
    '工具目录不可用。此界面无法调用任何工具。',
  'The main process has internal registry and policy services, but no tool is registered or invocable from this interface.':
    '主进程具有内部注册表与策略服务，但此界面未注册或调用任何工具。',
  'Review Security': '查看安全',
  'Read-only catalog. Execution is not exposed in this page.': '只读目录。本页不提供执行。',
  'Registered tool catalog': '已注册工具目录',
  Risk: '风险',
  Permissions: '权限',
  Approval: '审批',
  Status: '状态',
  None: '无',
  Required: '需要',
  'Not required': '不需要',
  Enabled: '已启用',
  Disabled: '已禁用',
  low: '低',
  medium: '中',
  high: '高',
  critical: '严重',
  'Registration requires a validated schema, risk classification and permission checks. This page does not execute tools.':
    '注册需要已验证的 Schema、风险分类与权限检查。本页不执行工具。',

  // Agents
  'Define a purpose. Choose a model. Set clear boundaries.':
    '定义目标，选择模型，设定清晰边界。',
  'New agent': '新建智能体',
  'Import draft': '导入草稿',
  'Import agent draft file': '导入智能体草稿文件',
  'Draft exceeds the 64 KiB import limit.': '草稿超过 64 KiB 导入上限。',
  'The draft could not be read.': '无法读取草稿。',
  'The draft is not a valid agent draft.': '草稿不是有效的智能体草稿。',
  'Imported draft. Choose a model and save to create a new agent.':
    '已导入草稿。请选择模型并保存以创建新智能体。',
  'Generation cancelled. Edit the description and retry when ready.':
    '生成已取消。可修改描述后重试。',
  'Describe the agent in 1–2000 characters.': '请用 1–2000 个字符描述智能体。',
  'Choose a model before generating a draft.': '生成草稿前请先选择模型。',
  'Draft generation failed.': '草稿生成失败。',
  'The model response was truncated. Try a shorter description.':
    '模型响应被截断，请尝试更短的描述。',
  'The model did not return a valid agent draft.': '模型未返回有效的智能体草稿。',
  'Generated draft applied. Review the fields and save to create it.':
    '已应用生成的草稿。请检查字段并保存以创建。',
  'Check the required fields and limits.': '请检查必填字段与限制。',
  'Agent could not be created. Check its name and model.':
    '无法创建智能体，请检查名称与模型。',
  'Agent could not be created.': '无法创建智能体。',
  'Create agent': '创建智能体',
  'Create an agent': '创建智能体',
  'Templates fill the form. Creating an agent stores configuration only; it does not start a runtime, attach tools or approve any operation.':
    '模板会填入表单。创建智能体只保存配置；不会启动运行时、附加工具或批准任何操作。',
  'Describe the agent for generation': '描述智能体以生成草稿',
  'e.g. Review pull requests for security risks and summarize findings.':
    '例如：审查拉取请求中的安全风险并总结发现。',
  'Generate draft': '生成草稿',
  'Cancel generation': '取消生成',
  'One bounded model call. Output is untrusted JSON: it fills the form only, never saves, runs or grants tools. Choose a model first.':
    '一次有界模型调用。输出是不可信 JSON：只填入表单，不会保存、运行或授予工具。请先选择模型。',
  Template: '模板',
  'Start from scratch': '从空白开始',
  Model: '模型',
  'Choose a model': '选择模型',
  Name: '名称',
  Description: '描述',
  'System prompt': '系统提示词',
  'Limits and memory': '限制与记忆',
  'Max iterations': '最大迭代次数',
  'Timeout (seconds)': '超时（秒）',
  'Max tool calls': '最大工具调用数',
  Memory: '记忆',
  Session: '会话',
  'Policy: Trusted tools v2 (default deny). Requested tools never grant access; tool calls remain unavailable.':
    '策略：可信工具 v2（默认拒绝）。请求的工具不会授予访问权限；工具调用仍不可用。',
  'Requested tools (not granted):': '请求的工具（未授予）：',
  'Loading model configurations.': '正在加载模型配置。',
  'Model configurations could not be loaded.': '无法加载模型配置。',
  'Desktop model data is unavailable.': '桌面模型数据不可用。',
  'Save a model configuration before creating an agent.': '创建智能体前请先保存模型配置。',
  'Creating agent': '正在创建智能体',
  Cancel: '取消',
  'Search agents': '搜索智能体',
  'Name or description': '名称或描述',
  'Agent library': '智能体库',
  'Read only': '只读',
  'Desktop data unavailable': '桌面数据不可用',
  'Agent data can only be loaded from the desktop application.': '智能体数据只能从桌面应用加载。',
  'Your agent library starts here': '你的智能体库从这里开始',
  'No agents are saved in this workspace.': '此工作区尚未保存智能体。',
  'Explore Models': '浏览模型',
  'No description': '无描述',
  Export: '导出',
  'Hide history': '隐藏历史',
  'View history': '查看历史',
  'Agent version history': '智能体版本历史',
  'Version history': '版本历史',
  'Version history is unavailable.': '版本历史不可用。',
  'Desktop data unavailable.': '桌面数据不可用。',
  'Next history page': '下一页历史',
  'Next page': '下一页',
  'Edit an agent': '编辑智能体',
  'Agent to edit': '要编辑的智能体',
  'Choose an agent': '选择智能体',
  'Save changes': '保存更改',
  'Delete agent': '删除智能体',
  'Agent changes could not be saved.': '智能体更改保存失败。',
  'Agents store configuration only. Imported drafts are saved only after you choose a model and confirm; runtime execution and tool calls remain unavailable.':
    '智能体只保存配置。导入草稿需选择模型并确认后才会保存；运行时执行与工具调用仍不可用。',

  // Agent templates
  'Project Assistant': '项目助手',
  'Clarifies goals, constraints and next steps for a project.':
    '澄清项目目标、约束与下一步。',
  'Code Reviewer': '代码审查员',
  'Reviews supplied code for correctness, security and maintainability.':
    '审查提供的代码，关注正确性、安全性与可维护性。',
  'Research Summarizer': '研究摘要助手',
  'Turns supplied notes into a structured brief with open questions.':
    '将提供的笔记整理为包含未决问题的结构化简报。',

  // Models
  'One workspace for local and cloud model configurations.':
    '统一管理本地与云端模型配置。',
  'Add model': '添加模型',
  'Model configurations can only be loaded from the desktop application.':
    '模型配置只能从桌面应用加载。',
  'No model configurations loaded': '未加载模型配置',
  'Add a model configuration to connect to a cloud or local provider.':
    '添加模型配置以连接云端或本地提供商。',
  'Credential saved. It is not displayed after saving.':
    '凭据已保存，保存后不再显示。',
  'Credential removed.': '凭据已移除。',
  'Model configurations': '模型配置',
  Connected: '已连接',
  Failed: '失败',
  Cancelled: '已取消',
  Testing: '测试中',
  Saved: '已保存',
  'Test again': '再次测试',
  'Retry test': '重试测试',
  Cancelling: '取消中',
  'Test connection': '测试连接',
  'Credential saved': '凭据已保存',
  'No credential saved': '未保存凭据',
  'Prompt running': '提示词运行中',
  Prompt: '提示词',
  Credential: '凭据',
  Edit: '编辑',
  Deleting: '删除中',
  Delete: '删除',
  'The value is sent only to the desktop Main process and is never returned to this page.':
    '该值只发送到桌面主进程，且不会返回此页面。',
  'API credential': 'API 凭据',
  'Saving credential': '正在保存凭据',
  'Save credential': '保存凭据',
  'Remove credential': '移除凭据',
  'Send one bounded prompt to the selected provider. The prompt is not stored; cancellation and provider errors are fixed and redacted.':
    '向所选提供商发送一次有界提示词。提示词不会保存；取消与提供商错误均使用固定脱敏消息。',
  'Test prompt': '测试提示词',
  'Running prompt': '正在运行提示词',
  'Run prompt': '运行提示词',
  'Model response': '模型响应',
  'The response was truncated to the public limit.': '响应已按公开上限截断。',
  'Add a model': '添加模型',
  'Edit model': '编辑模型',
  'Model credential': '模型凭据',
  Provider: '提供商',
  'Endpoint URL': '端点 URL',
  'Model name': '模型名称',
  Streaming: '流式输出',
  'Tool calling': '工具调用',
  'Credentials are not edited here. Changing provider, endpoint or model name clears any existing credential binding.':
    '此处不编辑凭据。更改提供商、端点或模型名称会清除现有凭据绑定。',
  'Create model': '创建模型',
  'Model configuration create, edit and delete run through the desktop Main process. Credentials are encrypted by the desktop credential store and never returned to this page; changing a target clears any existing credential binding.':
    '模型配置的创建、编辑与删除通过桌面主进程执行。凭据由桌面凭据存储加密，且不会返回此页面；更改目标会清除现有凭据绑定。',
  'Provider support': '提供商支持',
  'OpenAI-compatible': 'OpenAI 兼容',
  Ollama: 'Ollama',
  'Connection test': '连接测试',

  'Connected in': '已连接 ·',
  'Responded in': '响应耗时',
  'ms. Credentials stayed in the desktop process.': '毫秒。凭据保留在桌面进程。',
  'ms.': '毫秒。',
  'Connection test cancelled.': '连接测试已取消。',
  'Model invocation cancelled.': '模型调用已取消。',
  Capabilities: '能力',
  Close: '关闭',
  'Credential for': '凭据：',
  'Run prompt for': '运行提示词：',
  'Edit agent': '编辑智能体',
  'Workspace /': '工作区 /',
  '· Model': '· 模型',
  loaded: '个已加载',
  'Saved · v': '已保存 · v',
  'The value is sent only to the desktop Main process and is never displayed after saving. Saving replaces any credential already bound to this model.':
    '该值只发送到桌面主进程，保存后不再显示。保存会替换此模型已绑定的凭据。',
  'Send one bounded prompt to the selected provider. The prompt is not saved and does not start an Agent, use tools or persist a conversation.':
    '向所选提供商发送一次有界提示词。提示词不会保存，也不会启动智能体、使用工具或持久化对话。',
  "Saved cloud configurations are tested against the provider's models endpoint.":
    '已保存的云端配置会针对提供商的模型端点进行测试。',
  'Saved local configurations are tested against the Ollama tags endpoint.':
    '已保存的本地配置会针对 Ollama 标签端点进行测试。',

  // Shared fixed error messages
  'The request is invalid.': '请求无效。',
  'The request is not allowed.': '不允许此请求。',
  'The requested resource was not found.': '未找到请求的资源。',
  'The request conflicts with the current state.': '请求与当前状态冲突。',
  'Local storage is unavailable.': '本地存储不可用。',
  'The operation could not be completed.': '操作无法完成。',
  'The desktop connection is unavailable.': '桌面连接不可用。',
  'The desktop response is invalid.': '桌面响应无效。',
  'The model endpoint is not allowed.': '不允许此模型端点。',
  'The model credential is unavailable.': '模型凭据不可用。',
  'The model provider rejected the credential.': '模型提供商拒绝了凭据。',
  'The model provider is unavailable.': '模型提供商不可用。',
  'The model provider did not respond in time.': '模型提供商未及时响应。',
  'The model request was cancelled.': '模型请求已取消。',
  'The model provider returned an invalid response.': '模型提供商返回了无效响应。',
};

const PATTERNS: readonly [RegExp, (match: RegExpMatchArray) => string][] = [
  [/^(\d+) loaded$/u, (m) => `${m[1]} 个已加载`],
  [/^Version (\d+) · Model (.+)$/u, (m) => `版本 ${m[1]} · 模型 ${m[2]}`],
  [/^Version (\d+)$/u, (m) => `版本 ${m[1]}`],
  [/^Saved · v(\d+)$/u, (m) => `已保存 · v${m[1]}`],
  [/^Connected in (\d+) ms$/u, (m) => `已连接 · ${m[1]} 毫秒`],
  [/^Responded in (\d+) ms$/u, (m) => `响应耗时 ${m[1]} 毫秒`],
  [/^Run prompt with (.+)$/u, (m) => `使用 ${m[1]} 运行提示词`],
  [/^Model prompt for (.+)$/u, (m) => `${m[1]} 的模型提示词`],
  [/^Delete (.+)\? This removes its saved history\.$/u, (m) =>
    `删除 ${m[1]}？其保存的历史也会被移除。`],
  [/^Delete (.+)\? This removes the saved model configuration\.$/u, (m) =>
    `删除 ${m[1]}？已保存的模型配置也会被移除。`],
  [/^Remove the saved credential for (.+)\?$/u, (m) =>
    `移除 ${m[1]} 已保存的凭据？`],
  [/^Connected in (\d+) ms\. Credentials stayed in the desktop process\.$/u, (m) =>
    `已连接 · ${m[1]} 毫秒。凭据保留在桌面进程。`],
  [/^Responded in (\d+) ms\.?$/u, (m) => `响应耗时 ${m[1]} 毫秒。`],
  [/^Workspace \/ (.+)$/u, (m) => `工作区 / ${m[1]}`],
];

function translateCore(value: string): string | undefined {
  if (EXACT[value]) return EXACT[value];
  for (const [pattern, replace] of PATTERNS) {
    const match = value.match(pattern);
    if (match) return replace(match);
  }
  return undefined;
}

export function translateUiText(value: string): string {
  if (!value) return value;
  const match = /^(\s*)([\s\S]*?)(\s*)$/u.exec(value);
  if (!match) return value;
  const core = match[2].replace(/\s+/gu, ' ').trim();
  if (!core || /[\u3400-\u9fff]/u.test(core)) return value;
  const translated = translateCore(core);
  return translated === undefined ? value : `${match[1]}${translated}${match[3]}`;
}

const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'TEXTAREA', 'PRE', 'CODE']);

function localizeTextNode(node: Text): void {
  if (!node.parentElement || SKIP_TAGS.has(node.parentElement.tagName)) return;
  if (node.parentElement.closest('[data-no-translate]')) return;
  const next = translateUiText(node.nodeValue ?? '');
  if (next !== node.nodeValue) node.nodeValue = next;
}

const ATTRIBUTES = ['aria-label', 'placeholder', 'title', 'alt'] as const;

function localizeElement(element: Element): void {
  if (element.closest('[data-no-translate]')) return;
  for (const name of ATTRIBUTES) {
    const current = element.getAttribute(name);
    if (!current) continue;
    const next = translateUiText(current);
    if (next !== current) element.setAttribute(name, next);
  }
}

export function localizeTree(root: ParentNode): void {
  if (root instanceof Element) localizeElement(root);
  const elements = root.querySelectorAll('*');
  for (const element of elements) localizeElement(element);
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let node = walker.nextNode();
  while (node) {
    if (node instanceof Text) localizeTextNode(node);
    node = walker.nextNode();
  }
}

export interface LocalizationOptions {
  readonly root?: ParentNode;
  readonly force?: boolean;
}

/** Install the display adapter. Tests are English by default; pass force:true to assert Chinese. */
export function installChineseLocalization(options: LocalizationOptions = {}): () => void {
  if (!options.force && import.meta.env.MODE === 'test') return () => {};
  if (typeof document === 'undefined') return () => {};
  const root = options.root ?? document.body;
  document.documentElement.lang = 'zh-CN';
  localizeTree(root);
  const observer = new MutationObserver((records) => {
    for (const record of records) {
      if (record.type === 'characterData' && record.target instanceof Text) {
        localizeTextNode(record.target);
      } else if (record.type === 'attributes' && record.target instanceof Element) {
        localizeElement(record.target);
      } else {
        for (const node of record.addedNodes) {
          if (node instanceof Text) localizeTextNode(node);
          else if (node instanceof Element) localizeTree(node);
        }
      }
    }
  });
  observer.observe(root, {
    subtree: true, childList: true, characterData: true, attributes: true,
    attributeFilter: [...ATTRIBUTES],
  });
  const originalConfirm = window.confirm;
  window.confirm = (message?: string) => originalConfirm(translateUiText(message ?? ''));
  return () => {
    observer.disconnect();
    window.confirm = originalConfirm;
  };
}