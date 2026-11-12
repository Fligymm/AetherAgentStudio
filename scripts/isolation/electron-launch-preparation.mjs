import path from 'node:path';
import { createHash } from 'node:crypto';
import {
  canonical, outputInventory, validateOutputInventory,
} from './infrastructure.mjs';
import { verifyBoundInputs } from './build-entry.mjs';
import { verifyRunManifest } from './run-lifecycle.mjs';
import { electronPreparationContract } from './electron-launch-contract.mjs';

const hash = (value) => createHash('sha256').update(canonical(value)).digest('hex');
const roles = ['main', 'renderer', 'preload'];

function configuration(plan, runId) {
  const contract = electronPreparationContract(plan, runId);
  // Main's current interface uses fixed role names, not configurable aliases.
  for (const [role, directory] of Object.entries(contract.directories))
    if (directory !== path.join(contract.root, role)) throw new Error('MAIN_ROLE_ALIAS_UNSUPPORTED');
  return {
    schema: 'aas-electron-isolation/1', runId,
    repository: contract.repository, root: contract.root,
    mainEntry: contract.outputs.mainEntry,
    rendererEntry: contract.outputs.rendererEntry,
    preloadEntry: contract.outputs.preloadEntry,
    userData: contract.directories.userData, sessionData: contract.directories.sessionData,
  };
}

function collect(prepared, inventory) {
  const result = {};
  for (const role of roles) {
    const directory = prepared.layout.directories[role];
    result[role] = validateOutputInventory(inventory(directory)).slice()
      .sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  }
  const expectedMain = prepared.configurations.expectedOutputs.mainFiles.map((file) => {
    const relative = path.relative(prepared.layout.directories.main, file);
    if (!relative || path.isAbsolute(relative) || relative === '..'
      || relative.startsWith(`..${path.sep}`)) throw new Error('MAIN_OUTPUT_ESCAPE');
    return relative.split(path.sep).join('/');
  }).sort();
  if (canonical(result.main.map((item) => item.path)) !== canonical(expectedMain)
    || !expectedMain.includes('electron/main/main.js')) throw new Error('MAIN_OUTPUT_SET_MISMATCH');
  if (canonical(result.preload.map((item) => item.path)) !== canonical(['preload.cjs']))
    throw new Error('PRELOAD_OUTPUT_SET_MISMATCH');
  if (!result.renderer.some((item) => item.path === 'index.html')
    || result.renderer.some((item) => item.path !== 'index.html'
      && !item.path.startsWith('assets/'))) throw new Error('RENDERER_OUTPUT_SET_MISMATCH');
  return result;
}

const defaults = { recheck: verifyBoundInputs, ownership: verifyRunManifest, inventory: outputInventory };

function checkedPreparation(prepared, { recheck, ownership, inventory }) {
  const runId = prepared.manifest.payload.runId;
  if (!/^[a-f0-9]{64}$/u.test(prepared.manifest.integrity.digest ?? ''))
    throw new Error('BUILD_MANIFEST_DIGEST_REQUIRED');
  const config = configuration(prepared.layout, runId);
  // Ownership requires this process's existing build context, never adoption.
  ownership(prepared.layout, prepared.manifest, ['completed']);
  recheck(prepared);
  const outputs = collect(prepared, inventory);
  recheck(prepared);
  ownership(prepared.layout, prepared.manifest, ['completed']);
  return {
    schema: 'aas-electron-output-binding/1', runId,
    manifestDigest: prepared.manifest.integrity.digest,
    configuration: config, outputs,
    limitations: ['file-inventory-only', 'not-atomic', 'not-authenticated',
      'not-dependency-resolution-proof', 'not-launch-authorization'],
  };
}

// Capture after the reviewed isolated build; retain the returned value in memory.
export function bindElectronOutputs(prepared, dependencies = {}) {
  const payload = JSON.parse(canonical(checkedPreparation(prepared, { ...defaults, ...dependencies })));
  return { payload, integrity: { algorithm: 'sha256', digest: hash(payload) } };
}

// Reobserve before handing configuration to a future managed launcher. No spawn.
export function prepareElectronLaunch(prepared, binding, dependencies = {}) {
  canonical(binding);
  if (!binding || Object.keys(binding).sort().join(',') !== 'integrity,payload'
    || canonical(binding.integrity) !== canonical({ algorithm: 'sha256', digest: hash(binding.payload) }))
    throw new Error('ELECTRON_OUTPUT_BINDING_INTEGRITY');
  const observed = checkedPreparation(prepared, { ...defaults, ...dependencies });
  if (canonical(observed) !== canonical(binding.payload)) throw new Error('ELECTRON_OUTPUTS_CHANGED');
  const serialized = canonical(observed.configuration);
  return {
    status: 'NOT_RUN', preparation: 'OUTPUT_BINDING_MATCHED',
    mainEntry: observed.configuration.mainEntry,
    environmentPatch: { AAS_ELECTRON_ISOLATION: serialized },
    bindingDigest: binding.integrity.digest,
    remainingGates: ['PARENT_TRUST', 'EXECUTABLE_IDENTITY', 'EXTERNAL_MODULE_RESOLUTION',
      'PROCESS_TREE_OBSERVATION', 'EVIDENCE_ARCHIVE'],
  };
}
