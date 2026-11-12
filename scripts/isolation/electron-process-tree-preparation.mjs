import { canonical } from './infrastructure.mjs';

const fail = () => { throw new Error('INVALID_PROCESS_TREE_EVIDENCE'); };
const keys = (value, names) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).sort().join(',') !== names.slice().sort().join(',')) fail();
};
const runId = (value) => typeof value === 'string' && /^[a-zA-Z0-9-]{1,80}$/u.test(value);
const pid = (value) => Number.isSafeInteger(value) && value > 0;

// Contract only: no process enumeration, handles, termination, or cleanup.
export function normalizeProcessTreeEvidence(value, expectedRunId) {
  try {
    keys(value, ['runId', 'rootPid', 'rootIdentity', 'descendants', 'identitySource',
      'descendantSource', 'stopObservation']);
    if (!runId(expectedRunId) || value.runId !== expectedRunId || !pid(value.rootPid)
      || !['NONE', 'SUPPLIED_ADAPTER', 'INDEPENDENT_OS_QUERY'].includes(value.identitySource)
      || !['NONE', 'SUPPLIED_ADAPTER', 'INDEPENDENT_OS_QUERY'].includes(value.descendantSource)
      || !['NOT_OBSERVED', 'STOPPED', 'REMAINS', 'UNKNOWN'].includes(value.stopObservation)
      || !Array.isArray(value.descendants) || value.descendants.length > 4096) fail();
    if (value.rootIdentity !== null) {
      keys(value.rootIdentity, ['pid', 'parentPid', 'creationIdentity']);
      if (!pid(value.rootIdentity.pid) || !pid(value.rootIdentity.parentPid)
        || value.rootIdentity.pid !== value.rootPid
        || value.rootIdentity.parentPid === value.rootPid
        || typeof value.rootIdentity.creationIdentity !== 'string'
        || !value.rootIdentity.creationIdentity.trim()
        || value.rootIdentity.creationIdentity.length > 128) fail();
    }
    if (value.rootIdentity === null && value.descendants.length) fail();
    const parents = new Map();
    for (const item of value.descendants) {
      keys(item, ['pid', 'parentPid', 'creationIdentity']);
      if (!pid(item.pid) || !pid(item.parentPid)
        || item.pid === value.rootPid || item.pid === item.parentPid
        || item.pid === value.rootIdentity?.parentPid || parents.has(item.pid)
        || typeof item.creationIdentity !== 'string' || !item.creationIdentity.trim()
        || item.creationIdentity.length > 128) fail();
      parents.set(item.pid, item.parentPid);
    }
    // Each unique descendant must reach this root, regardless of report order.
    const connected = new Set([value.rootPid]);
    for (const child of parents.keys()) {
      const active = new Set();
      let current = child;
      while (!connected.has(current)) {
        if (active.has(current) || !parents.has(current)) fail();
        active.add(current);
        current = parents.get(current);
      }
      for (const member of active) connected.add(member);
    }
    // Source labels are caller data, not an independently authenticated OS observation.
    return {
      schema: 'aas-electron-process-tree-evidence/1',
      runId: value.runId, rootPid: value.rootPid,
      identityStatus: 'UNKNOWN',
      descendantStatus: 'UNKNOWN',
      processTree: 'UNKNOWN',
      externalStop: 'EVIDENCE_INSUFFICIENT',
      executionAuthorized: false, terminationAuthorized: false, cleanupAuthorized: false,
      limitations: ['contract-only', 'source-labels-are-not-authentication',
        'no-windows-implementation', 'no-process-control'],
    };
  } catch { fail(); }
}

export function detachedProcessTreeEvidence(value) {
  try { return JSON.parse(canonical(value)); } catch { fail(); }
}
