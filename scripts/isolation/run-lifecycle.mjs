import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { absolute, canonical, inspectPath, assertFresh } from './infrastructure.mjs';

const contexts = new Map();
const transitions = { initializing: ['ready', 'failed'], ready: ['building', 'failed'],
  building: ['completed', 'failed'], completed: [], failed: [] };
const digest = (value) => createHash('sha256').update(canonical(value)).digest('hex');
const identity = (file) => {
  const s = fs.lstatSync(file, { bigint: true });
  return { dev: String(s.dev), ino: String(s.ino), birth: String(s.birthtimeNs) };
};
function exclusiveJson(file, value) {
  inspectPath(file);
  const fd = fs.openSync(file, 'wx', 0o600);
  try { fs.writeFileSync(fd, canonical(value) + '\n'); fs.fsyncSync(fd); }
  finally { fs.closeSync(fd); }
}
function readJson(file) {
  inspectPath(file);
  if (!fs.lstatSync(file).isFile() || fs.statSync(file).size > 1024 * 1024)
    throw new Error('RUN_RECORD_SIZE_OR_TYPE');
  const text = fs.readFileSync(file, 'utf8');
  const value = JSON.parse(text);
  if (text !== canonical(value) + '\n') throw new Error('RUN_RECORD_NONCANONICAL');
  return value;
}

function isOwnerMarker(value, root) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).sort().join(',') !== 'root,runId,schema,token'
    || value.schema !== 'aas-run-owner/1'
    || typeof value.root !== 'string' || typeof value.runId !== 'string'
    || typeof value.token !== 'string'
    || !/^[a-zA-Z0-9-]{1,80}$/u.test(value.runId)
    || !value.token) return false;
  try { return absolute(value.root) === value.root && value.root === root; }
  catch { return false; }
}

function sceneEvidence(root) {
  const evidence = [];
  const markerPath = path.join(root, '.aas-owner.json');
  let marker;
  try {
    const stat = fs.lstatSync(markerPath);
    if (!stat.isFile()) evidence.push('owner-marker-not-file');
    else {
      marker = readJson(markerPath);
      if (!isOwnerMarker(marker, root)) {
        evidence.push('owner-marker-invalid');
        marker = undefined;
      }
    }
  } catch (error) {
    evidence.push(error.code === 'ENOENT' ? 'owner-marker-missing'
      : error instanceof SyntaxError || !error.code ? 'owner-marker-invalid' : 'owner-marker-unreadable');
  }
  const stateFiles = fs.readdirSync(root).filter((name) => name.startsWith('.aas-state-')).sort();
  if (!stateFiles.length) evidence.push('state-records-missing');
  if (stateFiles.some((name) => name.endsWith('.pending'))) evidence.push('pending-record-present');
  if (stateFiles.some((name) => !/\.json$|\.pending$/u.test(name))) evidence.push('state-name-invalid');
  let state;
  if (marker && stateFiles.some((name) => name.endsWith('.json'))) {
    try { state = readRunState({ root, marker, identity: identity(root) }); }
    catch { evidence.push('state-records-invalid-or-incomplete'); }
  }
  return { marker, state, evidence };
}

export function classifyRunScene(root) {
  let normalized;
  try {
    normalized = inspectPath(root);
    if (!fs.lstatSync(normalized).isDirectory()) return {
      classification: 'unsafe-non-directory', evidence: ['root-not-directory'],
      unknown: ['ownership', 'process-state'], recommendation: 'retain-and-escalate',
    };
  } catch {
    return {
      classification: 'unsafe-path-or-unreadable', evidence: ['root-path-unverifiable'],
      unknown: ['ownership', 'process-state', 'state'], recommendation: 'retain-and-escalate',
    };
  }
  const { marker, state, evidence } = sceneEvidence(normalized);
  if (!marker) evidence.push('ownership-unproven');
  if (!state) evidence.push('state-unproven');
  let classification = 'indeterminate-retain';
  if (evidence.includes('owner-marker-missing')) classification = 'unclaimed-or-partial';
  else if (evidence.some((item) => item.includes('invalid') || item.includes('unreadable')
    || item === 'owner-marker-not-file'))
    classification = 'corrupt-or-incomplete';
  else if (state?.state === 'completed' || state?.state === 'failed')
    classification = 'terminal-evidence-present';
  else if (state) classification = 'nonterminal-process-state-unknown';
  return {
    classification, evidence, state: state?.state ?? null, runId: marker?.runId ?? null,
    unknown: ['original-process-alive-or-stopped', 'external-writer-absence'],
    recommendation: 'retain-no-adopt-no-cleanup',
  };
}

export function assertOwned(context) {
  inspectPath(context.root);
  if (canonical(identity(context.root)) !== canonical(context.identity))
    throw new Error('RUN_DIRECTORY_REPLACED');
  const marker = readJson(path.join(context.root, '.aas-owner.json'));
  if (!isOwnerMarker(marker, context.root) || canonical(marker) !== canonical(context.marker))
    throw new Error('RUN_OWNER_MISMATCH');
  return context;
}

export function claimRun(plan, runId) {
  if (!/^[a-zA-Z0-9-]{1,80}$/u.test(runId)) throw new Error('RUN_ID_REQUIRED');
  plan = assertFresh(plan);
  inspectPath(plan.root);
  fs.mkdirSync(plan.root, { recursive: false, mode: 0o700 });
  // A failure before marker creation leaves an unowned directory. Never adopt it.
  try {
    inspectPath(plan.root);
    const marker = { schema: 'aas-run-owner/1', root: plan.root, runId, token: randomUUID() };
    const context = { root: plan.root, marker, identity: identity(plan.root) };
    exclusiveJson(path.join(plan.root, '.aas-owner.json'), marker);
    assertOwned(context);
    contexts.set(plan.root, context);
    publish(context, null, 'initializing', null);
    return context;
  } catch { throw new Error('RUN_CLAIM_INCOMPLETE_FAILURE_MARKER_UNSAFE_OR_UNWRITABLE_SCENE_RETAINED'); }
}

export function contextFor(plan, runId) {
  const context = contexts.get(plan.root);
  if (!context || (runId !== undefined && context.marker.runId !== runId))
    throw new Error('RUN_OWNERSHIP_CONTEXT_MISSING_OR_RUN_ID_MISMATCH');
  return assertOwned(context);
}

function stateFile(index) { return `.aas-state-${String(index).padStart(4, '0')}`; }

export function readRunState(context) {
  assertOwned(context);
  const files = fs.readdirSync(context.root).filter((name) => name.startsWith('.aas-state-')).sort();
  if (!files.length || files.length > 24) throw new Error('RUN_STATE_MISSING_OR_EXCESSIVE');
  let previous = null;
  let sequence = 0;
  while (files.includes(stateFile(sequence) + '.json')) {
    const stem = path.join(context.root, stateFile(sequence));
    if (!files.includes(stateFile(sequence) + '.pending')) throw new Error('RUN_STATE_PUBLICATION_INCOMPLETE');
    const event = readJson(stem + '.json');
    if (canonical(event) !== canonical(readJson(stem + '.pending'))
      || event.schema !== 'aas-run-state/1' || event.sequence !== sequence
      || event.runId !== context.marker.runId || event.token !== context.marker.token
      || event.previous !== (previous ? digest(previous) : null)
      || !Object.hasOwn(transitions, event.state)
      || (previous ? !transitions[previous.state].includes(event.state) : event.state !== 'initializing'))
      throw new Error('RUN_STATE_CORRUPT');
    if (['ready', 'building', 'completed'].includes(event.state)
      && !/^[a-f0-9]{64}$/u.test(event.manifestDigest ?? '')) throw new Error('RUN_MANIFEST_BINDING_MISSING');
    if (previous?.manifestDigest && previous.manifestDigest !== event.manifestDigest)
      throw new Error('RUN_MANIFEST_BINDING_CHANGED');
    previous = event;
    sequence++;
  }
  if (files.length !== sequence * 2) throw new Error('RUN_STATE_PUBLICATION_INCOMPLETE');
  return previous;
}

function publish(context, previous, state, manifestDigest) {
  assertOwned(context);
  const event = { schema: 'aas-run-state/1', runId: context.marker.runId,
    token: context.marker.token, sequence: previous ? previous.sequence + 1 : 0,
    previous: previous ? digest(previous) : null, state, manifestDigest };
  const stem = path.join(context.root, stateFile(event.sequence));
  // Node rename() can replace a destination. Publish with a no-replace hard link
  // instead; retain the fsynced pending file as evidence. Unsupported FS refuses.
  exclusiveJson(stem + '.pending', event);
  assertOwned(context);
  inspectPath(stem + '.json');
  fs.linkSync(stem + '.pending', stem + '.json');
  assertOwned(context);
  return event;
}

export function transitionRun(context, state, manifestDigest, validate) {
  const previous = readRunState(context);
  if (!transitions[previous.state].includes(state)) throw new Error('RUN_TRANSITION_DENIED');
  if (previous.manifestDigest && previous.manifestDigest !== manifestDigest)
    throw new Error('RUN_MANIFEST_BINDING_CHANGED');
  if (['ready', 'building', 'completed'].includes(state)) {
    if (!/^[a-f0-9]{64}$/u.test(manifestDigest ?? '')) throw new Error('RUN_MANIFEST_BINDING_MISSING');
    if (typeof validate !== 'function') throw new Error('RUN_TRANSITION_VALIDATOR_REQUIRED');
    validate();
  }
  return publish(context, previous, state, manifestDigest ?? previous.manifestDigest);
}

export function failRun(context) {
  try {
    const state = readRunState(context);
    if (state.state !== 'failed' && state.state !== 'completed')
      transitionRun(context, 'failed', state.manifestDigest);
    return 'SCENE_RETAINED';
  } catch {
    return 'FAILURE_MARKER_UNSAFE_OR_UNWRITABLE_SCENE_RETAINED';
  }
}

export function verifyRunManifest(plan, manifest, states) {
  const context = contextFor(plan, manifest.payload.runId);
  const current = readRunState(context);
  if (!states.includes(current.state)
    || (current.manifestDigest !== null && current.manifestDigest !== manifest.integrity.digest))
    throw new Error('RUN_STATE_OR_MANIFEST_MISMATCH');
  return context;
}
