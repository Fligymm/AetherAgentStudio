import { canonical, preflight } from './infrastructure.mjs';
import { electronPreparationContract } from './electron-launch-contract.mjs';

// Read-only readiness assessment. No claim, build, import of Electron, or spawn.
// Even a matching workspace cannot authorize real Main execution.
export function assessElectronPreparation(plan, baseline, runId, {
  checkWorkspace = preflight,
} = {}) {
  try {
    const contract = electronPreparationContract(plan, runId);
    const checked = checkWorkspace(plan, baseline);
    const observed = electronPreparationContract(checked, runId);
    if (canonical(contract) !== canonical(observed))
      throw new Error('ELECTRON_LAYOUT_CHANGED');
    return {
      schema: 'aas-electron-preflight/1', status: 'NOT_RUN',
      preparation: 'WORKSPACE_PREFLIGHT_MATCHED',
      reason: 'IMPLEMENTATION_PREREQUISITES_MISSING', contract,
      operations: { claimed: false, built: false, launched: false,
        databaseOpened: false, cleaned: false },
    };
  } catch {
    return {
      schema: 'aas-electron-preflight/1', status: 'NOT_RUN',
      preparation: 'REFUSED', reason: 'PREPARATION_PREFLIGHT_FAILED',
      operations: { claimed: false, built: false, launched: false,
        databaseOpened: false, cleaned: false },
    };
  }
}
