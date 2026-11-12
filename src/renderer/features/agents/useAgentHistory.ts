import { useEffect, useState } from 'react';
import { agentHistoryResultSchema } from '../../../shared/ipc';
import type { AgentHistoryPage } from '../../../shared/agent-definition';

type State = { status: 'idle' | 'loading' | 'unavailable' | 'error' } |
  { status: 'ready'; page: AgentHistoryPage };

export function useAgentHistory(agentId: string | undefined, afterVersion?: number) {
  const [state, setState] = useState<State>({ status: 'idle' });
  useEffect(() => {
    let cancelled = false;
    if (!agentId) return () => { cancelled = true; };
    async function load() {
      if (!window.aether) { setState({ status: 'unavailable' }); return; }
      setState({ status: 'loading' });
      try {
        const result = agentHistoryResultSchema.parse(await window.aether.listAgentHistory({
          agentId, limit: 20, ...(afterVersion ? { afterVersion } : {}),
        }));
        if (!cancelled) setState(result.ok ? { status: 'ready', page: result.data } : { status: 'error' });
      } catch {
        if (!cancelled) setState({ status: 'error' });
      }
    }
    void load();
    return () => { cancelled = true; };
  }, [agentId, afterVersion]);
  return agentId ? state : { status: 'idle' as const };
}
