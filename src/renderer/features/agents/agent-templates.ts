import { AGENT_LIMITS, type AgentDraft } from '../../../shared/agent-definition';

/** Static UI presets. They are configuration text only and grant no authority. */
export interface AgentTemplate {
  id: string;
  label: string;
  description: string;
  systemPrompt: string;
  executionConfig: AgentDraft['executionConfig'];
}

export const AGENT_TEMPLATES: readonly AgentTemplate[] = Object.freeze([
  Object.freeze({
    id: 'project-assistant',
    label: 'Project Assistant',
    description: 'Clarifies goals, constraints and next steps for a project.',
    systemPrompt: 'You are a careful project assistant. Clarify the goal, list constraints, '
      + 'propose a short plan, and flag risks. You cannot run commands, browse the web, '
      + 'or access files in this workspace; ask the user to supply any missing context.',
    executionConfig: Object.freeze({ maxIterations: 8, timeoutMs: 300000, maxToolCalls: 0 }),
  }),
  Object.freeze({
    id: 'code-reviewer',
    label: 'Code Reviewer',
    description: 'Reviews supplied code for correctness, security and maintainability.',
    systemPrompt: 'You are a strict code reviewer. Identify correctness, security and '
      + 'maintainability issues in the code the user supplies. Rank findings by severity, '
      + 'cite the relevant lines, and avoid speculative claims. You cannot run tests or '
      + 'access the repository; state clearly when a finding needs verification.',
    executionConfig: Object.freeze({ maxIterations: 6, timeoutMs: 300000, maxToolCalls: 0 }),
  }),
  Object.freeze({
    id: 'research-summarizer',
    label: 'Research Summarizer',
    description: 'Turns supplied notes into a structured brief with open questions.',
    systemPrompt: 'You summarize supplied notes into a structured brief: key claims, evidence, '
      + 'open questions and recommended next steps. Do not invent sources. You cannot browse '
      + 'the web or access files; distinguish what the notes say from your own suggestions.',
    executionConfig: Object.freeze({ maxIterations: 4, timeoutMs: 120000, maxToolCalls: 0 }),
  }),
]);

export const DEFAULT_EXECUTION_CONFIG = Object.freeze({
  maxIterations: 8,
  timeoutMs: 300000,
  maxToolCalls: 0,
});

export function findAgentTemplate(id: string): AgentTemplate | undefined {
  return AGENT_TEMPLATES.find((template) => template.id === id);
}

/** Keeps preset text inside the shared contract even if a preset is edited later. */
export function assertTemplateBounds(templates: readonly AgentTemplate[]): void {
  for (const template of templates) {
    if (template.label.length > AGENT_LIMITS.name
      || template.description.length > AGENT_LIMITS.description
      || template.systemPrompt.length > AGENT_LIMITS.systemPrompt
      || template.executionConfig.maxIterations < 1
      || template.executionConfig.maxIterations > AGENT_LIMITS.maxIterations
      || template.executionConfig.timeoutMs < 1
      || template.executionConfig.timeoutMs > AGENT_LIMITS.timeoutMs
      || template.executionConfig.maxToolCalls < 0
      || template.executionConfig.maxToolCalls > AGENT_LIMITS.maxToolCalls)
      throw new Error('AGENT_TEMPLATE_OUT_OF_BOUNDS');
  }
}