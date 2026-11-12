import { useCallback, useEffect, useState } from 'react';
import { agentListResultSchema } from '../../../shared/ipc';
import type { AgentListRequest, AgentPage } from '../../../shared/agent-definition';

type State = { status: 'loading' | 'unavailable' | 'error' } |
  { status: 'ready'; page: AgentPage };

export function useAgents(request: AgentListRequest = { limit: 20 }) {
  const { limit, afterId, query } = request;
  const [state, setState] = useState<State>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const reload = useCallback(() => setAttempt((value) => value + 1), []);
  useEffect(() => {
    let cancelled = false;
    async function load() {
      if (!window.aether) { setState({ status: 'unavailable' }); return; }
      setState({ status: 'loading' });
      try {
        const result = agentListResultSchema.parse(await window.aether.listAgents({ limit, afterId, query }));
        if (!cancelled) setState(result.ok ? { status: 'ready', page: result.data } : { status: 'error' });
      } catch {
        if (!cancelled) setState({ status: 'error' });
      }
    }
    void load();
    return () => { cancelled = true; };
  }, [attempt, limit, afterId, query]);
  return { ...state, retry: reload };
}
