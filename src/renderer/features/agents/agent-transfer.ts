import type { AgentDefinition } from '../../../shared/agent-definition';
import { agentDraftFileName, serializeAgentDraft } from '../../../shared/agent-portable';

/** Renderer-only download; no file-system or Node access. */
export function downloadAgentDraft(agent: AgentDefinition): void {
  const blob = new Blob([serializeAgentDraft(agent)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = agentDraftFileName(agent.name);
  anchor.rel = 'noopener';
  try {
    document.body.append(anchor);
    anchor.click();
  } finally {
    anchor.remove();
    URL.revokeObjectURL(url);
  }
}