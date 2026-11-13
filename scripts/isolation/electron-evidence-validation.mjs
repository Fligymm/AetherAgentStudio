import { createHash } from 'node:crypto';
import { canonical } from './infrastructure.mjs';

const requireValue = (condition) => { if (!condition) throw new Error(); };
const hash = (value) => createHash('sha256').update(canonical(value)).digest('hex');
const emptyHash = createHash('sha256').update('').digest('hex');
const integer = (value, min, max) => Number.isSafeInteger(value) && value >= min && value <= max;
const sha256 = (value) => typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value);
const runId = (value) => typeof value === 'string' && /^[a-zA-Z0-9-]{1,80}$/u.test(value);
const boolean = (value) => requireValue(typeof value === 'boolean');
const signal = (value) => value === null
  || (typeof value === 'string' && /^SIG[A-Z0-9]{1,16}$/u.test(value));
const observerTypes = ['spawn', 'error', 'exit', 'close', 'watchdog',
  'parent-termination-request', 'stdout-error', 'stderr-error'];
const evidenceLimitations = ['unkeyed-digest-is-not-authentication',
  'not-independent-process-identity', 'adapter-attachment-does-not-prove-process-launch-binding',
  'pre-attachment-events-cannot-be-recovered', 'no-descendant-observation',
  'hashes-are-not-raw-log-archives', 'not-a-complete-EL-17-manifest'];
const observerLimitations = ['no-descendant-observer',
  'identity-is-supplied-not-independently-verified', 'exit-close-and-protocol-claims-are-not-tree-stop-proof'];

// Inspect data descriptors before reading values: no getters or unexpected properties.
function keys(value, names) {
  requireValue(value !== null && typeof value === 'object'
    && Object.getPrototypeOf(value) === Object.prototype
    && Object.getOwnPropertySymbols(value).length === 0);
  const descriptors = Object.getOwnPropertyDescriptors(value);
  requireValue(Object.keys(descriptors).length === names.length
    && names.every((name) => Object.hasOwn(descriptors, name)));
  requireValue(Object.values(descriptors).every((d) => d.enumerable && Object.hasOwn(d, 'value')));
}

function array(value, max) {
  requireValue(Array.isArray(value) && Object.getPrototypeOf(value) === Array.prototype
    && value.length <= max
    && Object.getOwnPropertySymbols(value).length === 0
    && Object.keys(value).length === value.length);
  const descriptors = Object.getOwnPropertyDescriptors(value);
  requireValue(Object.keys(descriptors).length === value.length + 1);
  for (let i = 0; i < value.length; i++)
    requireValue(descriptors[i]?.enumerable && Object.hasOwn(descriptors[i], 'value'));
}

function literalList(value, expected) {
  array(value, expected.length);
  requireValue(value.length === expected.length && value.every((item, i) => item === expected[i]));
}

function binding(value) {
  keys(value, ['runId', 'outputBindingDigest', 'executableBindingDigest', 'launchDescriptionDigest']);
  requireValue(runId(value.runId));
  for (const name of ['outputBindingDigest', 'executableBindingDigest', 'launchDescriptionDigest'])
    requireValue(sha256(value[name]));
}

function stopBoundary(value) {
  requireValue(value.processTree === 'UNKNOWN' && value.externalStop === 'EVIDENCE_INSUFFICIENT'
    && value.cleanupAuthorized === false);
}

function terminal(value) {
  if (value === null) return;
  keys(value, ['code', 'signal']);
  requireValue((value.code === null || integer(value.code, -2147483648, 0xffffffff))
    && signal(value.signal));
}

function events(value, timestamped) {
  array(value, 128);
  let previous = null, timeValid = true;
  for (const [i, event] of value.entries()) {
    keys(event, timestamped ? ['sequence', 'type', 'timestamp'] : ['sequence', 'type']);
    requireValue(event.sequence === i && (timestamped
      ? [...observerTypes, 'attached', 'stdout-end', 'stderr-end', 'disposed']
      : observerTypes).includes(event.type));
    if (!timestamped) continue;
    if (event.timestamp === null) { timeValid = false; continue; }
    const time = event.timestamp;
    keys(time, ['wallTime', 'monotonicMs']);
    requireValue(typeof time.wallTime === 'string' && time.wallTime.length === 24
      && new Date(time.wallTime).toISOString() === time.wallTime
      && integer(time.monotonicMs, 0, Number.MAX_SAFE_INTEGER));
    if (previous && (time.wallTime < previous.wallTime || time.monotonicMs < previous.monotonicMs))
      timeValid = false;
    previous = time;
  }
  return timeValid;
}

function observation(value) {
  keys(value, ['runId', 'identity', 'observedPid', 'events', 'spawn', 'error', 'exit', 'close',
    'watchdog', 'parentTermination', 'insufficient', 'classification', 'streamSummary',
    'processTree', 'externalStop', 'cleanupAuthorized', 'limitations']);
  requireValue(runId(value.runId));
  requireValue(value.observedPid === null || integer(value.observedPid, 1, Number.MAX_SAFE_INTEGER));
  if (value.identity !== null) {
    keys(value.identity, ['pid', 'parentPid', 'creationIdentity']);
    requireValue(integer(value.identity.pid, 1, Number.MAX_SAFE_INTEGER)
      && integer(value.identity.parentPid, 1, Number.MAX_SAFE_INTEGER)
      && typeof value.identity.creationIdentity === 'string'
      && /^[a-zA-Z0-9:.-]{1,128}$/u.test(value.identity.creationIdentity));
  }
  for (const key of ['spawn', 'error', 'watchdog', 'parentTermination', 'insufficient'])
    boolean(value[key]);
  terminal(value.exit); terminal(value.close);
  events(value.events, false);
  stopBoundary(value);
  literalList(value.limitations, observerLimitations);
  keys(value.streamSummary, ['stdout', 'stderr']);
  for (const summary of Object.values(value.streamSummary)) {
    keys(summary, ['bytes', 'lines', 'partialLine', 'ended', 'exceeded', 'protocolClaims']);
    requireValue(integer(summary.bytes, 0, 65536) && integer(summary.lines, 0, 65536));
    for (const name of ['partialLine', 'ended', 'exceeded']) boolean(summary[name]);
    keys(summary.protocolClaims, ['QUIESCENT', 'DRAINED', 'STOPPED']);
    const counts = Object.values(summary.protocolClaims);
    requireValue(counts.every((n) => integer(n, 0, 65536))
      && counts.reduce((a, b) => a + b, 0) <= summary.lines);
  }
  let expected = 'EVIDENCE_INSUFFICIENT';
  if (!value.insufficient) {
    if (value.watchdog) expected = 'TIMEOUT';
    else if (value.parentTermination) expected = 'PARENT_TERMINATION';
    else if (value.error && !value.spawn && !value.exit && value.close) expected = 'SPAWN_FAILURE';
    else if (value.spawn && !value.error && value.exit && value.close
      && canonical(value.exit) === canonical(value.close))
      expected = value.exit.code === 0 && value.exit.signal === null ? 'NATURAL_EXIT' : 'ABNORMAL_EXIT';
  }
  requireValue(value.classification === expected);
}

// Positive capture claims get additional ordering and cross-field checks.
// Degraded producer snapshots remain consumable as degraded evidence, never upgraded.
function captured(payload, timeValid) {
  const o = payload.observation, types = o.events.map((event) => event.type);
  requireValue(timeValid && !payload.disposed && !o.insufficient
    && o.classification !== 'EVIDENCE_INSUFFICIENT' && payload.journal.at(-1).type === 'close');
  requireValue(!types.some((type) => ['stdout-error', 'stderr-error'].includes(type))
    && !payload.journal.some((event) => event.type === 'disposed'));
  requireValue(canonical(types) === canonical(payload.journal
    .filter((event) => observerTypes.includes(event.type)).map((event) => event.type)));
  for (const [name, type] of [['spawn', 'spawn'], ['error', 'error'],
    ['watchdog', 'watchdog'], ['parentTermination', 'parent-termination-request']])
    requireValue(o[name] === types.includes(type));
  for (const name of ['spawn', 'error', 'exit', 'close']) {
    requireValue(types.filter((type) => type === name).length <= 1);
    if (['exit', 'close'].includes(name)) requireValue((o[name] !== null) === types.includes(name));
  }
  const index = (type) => types.indexOf(type);
  if (o.spawn) requireValue(o.observedPid !== null);
  if (o.identity && o.spawn) requireValue(o.identity.pid === o.observedPid);
  if (o.spawn && o.close) requireValue(index('spawn') < index('close'));
  if (o.exit) requireValue(o.spawn && index('spawn') < index('exit') && index('exit') < index('close'));
  if (o.spawn && o.error) requireValue(index('spawn') < index('error'));
  if (o.error && o.exit) requireValue(index('error') < index('exit'));
  if (o.error && o.close) requireValue(index('error') < index('close'));
  for (const name of ['exit', 'close']) {
    if (o[name] === null) continue;
    const { code, signal: terminationSignal } = o[name];
    requireValue((code !== null) !== (terminationSignal !== null)
      || (name === 'close' && code === null && terminationSignal === null && o.error && !o.spawn));
  }
  for (const type of ['watchdog', 'parent-termination-request']) {
    for (let i = 0; i < types.length; i++) if (types[i] === type)
      requireValue((!o.exit || i < index('exit')) && (!o.close || i < index('close')));
  }
  const spawnIndex = payload.journal.findIndex((event) => event.type === 'spawn');
  if (o.spawn) requireValue(spawnIndex >= 0);
  for (const name of ['stdout', 'stderr']) {
    const s = payload.streams[name], summary = o.streamSummary[name];
    const endIndex = payload.journal.findIndex((event) => event.type === `${name}-end`);
    // Do not trust producer captureComplete/ended flags: with a spawn, both
    // stream ends must occur strictly after it in the retained journal.
    requireValue(s.captureComplete && summary.ended && !summary.exceeded
      && summary.bytes === s.bytes
      && payload.journal.filter((event) => event.type === `${name}-end`).length === 1
      && (!o.spawn || endIndex > spawnIndex));
  }
}

// expectedBinding must come from the consumer's retained preparation context,
// NOT from the untrusted envelope. This validates structure/consistency, not provenance.
export function validateElectronObservationEvidence(envelope, expectedBinding) {
  try {
    binding(expectedBinding);
    keys(envelope, ['payload', 'integrity']);
    keys(envelope.integrity, ['algorithm', 'digest']);
    requireValue(envelope.integrity.algorithm === 'sha256' && sha256(envelope.integrity.digest));
    const p = envelope.payload;
    keys(p, ['schema', 'binding', 'scope', 'runtimeVerification', 'observation', 'journal',
      'streams', 'disposed', 'evidenceStatus', 'processTree', 'externalStop',
      'executionAuthorized', 'cleanupAuthorized', 'rawArchive', 'limitations']);
    binding(p.binding);
    requireValue(canonical(p.binding) === canonical(expectedBinding));
    requireValue(p.schema === 'aas-electron-observation-evidence/1'
      && p.scope === 'SUPPLIED_PROCESS_ADAPTER_ONLY' && p.runtimeVerification === 'NOT_VERIFIED'
      && p.executionAuthorized === false && p.rawArchive === 'NOT_WRITTEN');
    stopBoundary(p);
    literalList(p.limitations, evidenceLimitations);
    boolean(p.disposed);
    observation(p.observation);
    requireValue(p.observation.runId === p.binding.runId);
    const timeValid = events(p.journal, true);
    requireValue(p.journal.length > 0 && p.journal[0].type === 'attached'
      && p.journal.filter((e) => e.type === 'attached').length === 1);
    keys(p.streams, ['stdout', 'stderr']);
    for (const s of Object.values(p.streams)) {
      keys(s, ['bytes', 'sha256', 'coverage', 'ended', 'truncated', 'failed', 'captureComplete']);
      requireValue(integer(s.bytes, 0, 65536) && sha256(s.sha256)
        && s.coverage === 'ATTACHMENT_WINDOW_ONLY'
        && (s.bytes !== 0 || s.sha256 === emptyHash));
      for (const name of ['ended', 'truncated', 'failed', 'captureComplete']) boolean(s[name]);
      requireValue(s.captureComplete === (p.observation.close !== null
        && s.ended && !s.truncated && !s.failed && !p.disposed));
    }
    requireValue(['EVIDENCE_INSUFFICIENT', 'CAPTURED_ADAPTER_EVIDENCE'].includes(p.evidenceStatus));
    if (p.evidenceStatus === 'CAPTURED_ADAPTER_EVIDENCE') captured(p, timeValid);
    requireValue(envelope.integrity.digest === hash(p));
    return {
      status: 'VALIDATED_SUPPLIED_EVIDENCE', evidence: JSON.parse(canonical(envelope)),
      runtimeVerification: 'NOT_VERIFIED', processTree: 'UNKNOWN',
      executionAuthorized: false, cleanupAuthorized: false,
    };
  } catch { throw new Error('INVALID_ELECTRON_OBSERVATION_EVIDENCE'); }
}
