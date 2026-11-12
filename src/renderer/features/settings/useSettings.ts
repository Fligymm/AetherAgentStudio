import { useCallback, useEffect, useState } from 'react';
import { settingsGetResultSchema, settingsUpdateResultSchema } from '../../../shared/ipc';
import type { AppSettings, AppSettingsDraft } from '../../../shared/app-settings';

type State =
  | { status: 'loading' | 'unavailable' | 'error'; errorCode?: string }
  | { status: 'ready' | 'saving'; settings: AppSettings; errorCode?: string };

export function useSettings() {
  const [state, setState] = useState<State>({ status: 'loading' });

  const load = useCallback(async () => {
    if (!window.aether) {
      setState({ status: 'unavailable' });
      return;
    }
    setState((current) => current.status === 'ready' || current.status === 'saving'
      ? current : { status: 'loading' });
    try {
      const result = settingsGetResultSchema.parse(await window.aether.initializeSettings());
      setState(result.ok ? { status: 'ready', settings: result.data } : { status: 'error', errorCode: result.error.code });
    } catch {
      setState({ status: 'error' });
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => { void load(); }, 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  const update = useCallback(async (draft: AppSettingsDraft) => {
    if (state.status !== 'ready' || !window.aether) return false;
    setState({ status: 'saving', settings: state.settings });
    try {
      const result = settingsUpdateResultSchema.parse(await window.aether.updateSettings({
        expectedVersion: state.settings.version, draft,
      }));
      if (!result.ok) {
        setState({ status: 'ready', settings: state.settings, errorCode: result.error.code });
        return false;
      }
      setState({ status: 'ready', settings: result.data });
      return true;
    } catch {
      setState({ status: 'ready', settings: state.settings });
      return false;
    }
  }, [state]);

  return { state, retry: load, update };
}
