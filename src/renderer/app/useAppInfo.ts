import { useEffect, useState } from 'react';
import { appInfoResultSchema, type AppInfo } from '../../shared/ipc';
type State = { status: 'loading' | 'unavailable' | 'error' } | { status: 'ready'; info: AppInfo };
export function useAppInfo() {
  const [state, setState] = useState<State>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let cancelled = false;
    async function load() {
      if (!window.aether) { setState({ status: 'unavailable' }); return; }
      setState({ status: 'loading' });
      try {
        const result = appInfoResultSchema.parse(await window.aether.getAppInfo());
        if (!cancelled) setState(result.ok ? { status: 'ready', info: result.data } : { status: 'error' });
      } catch {
        // Never expose raw IPC errors or payloads.
        if (!cancelled) setState({ status: 'error' });
      }
    }
    void load();
    return () => { cancelled = true; };
  }, [attempt]);
  return { ...state, retry: () => setAttempt((value) => value + 1) };
}
export type AppInfoState = ReturnType<typeof useAppInfo>;
