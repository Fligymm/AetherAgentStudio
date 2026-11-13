import { useCallback, useEffect, useState } from 'react';
import { modelListResultSchema } from '../../../shared/ipc';
import type { ModelConfigListRequest, PublicModelConfigPage } from '../../../shared/model-config';

type State = { status: 'loading' | 'unavailable' | 'error' } |
  { status: 'ready'; page: PublicModelConfigPage };

export function useModels(request: ModelConfigListRequest = { limit: 100 }) {
  const { limit, afterId } = request;
  const [state, setState] = useState<State>({ status: 'loading' });
  const [revision, setRevision] = useState(0);
  const retry = useCallback(() => setRevision((value) => value + 1), []);
  useEffect(() => {
    let cancelled = false;
    async function load() {
      if (!window.aether) { setState({ status: 'unavailable' }); return; }
      setState({ status: 'loading' });
      try {
        const result = modelListResultSchema.parse(await window.aether.listModels({ limit, afterId }));
        if (!cancelled) setState(result.ok ? { status: 'ready', page: result.data } : { status: 'error' });
      } catch {
        if (!cancelled) setState({ status: 'error' });
      }
    }
    void load();
    return () => { cancelled = true; };
  }, [limit, afterId, revision]);
  return { ...state, retry };
}
