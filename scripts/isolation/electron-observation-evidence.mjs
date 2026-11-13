import { createHash } from 'node:crypto';
import { Buffer } from 'node:buffer';
import process from 'node:process';
import { canonical } from './infrastructure.mjs';
import { prepareElectronProcess } from './electron-process-preparation.mjs';
import { observeElectronProcess } from './electron-process-observer.mjs';

const digest = (value) => createHash('sha256').update(canonical(value)).digest('hex');
const systemClock = () => ({
  wallTime: new Date().toISOString(),
  monotonicMs: Number(process.hrtime.bigint() / 1000000n),
});
const emitter = (value) => value && typeof value.on === 'function'
  && typeof value.removeListener === 'function';

// Attach BEFORE a trusted adapter delivers events. This never launches a process.
// Dependencies are trusted parent capabilities, not serializable user configuration.
export function observeBoundElectronProcess(prepared, outputBinding, executableBinding,
  options, child, { processDependencies = {}, identity = null, clock = systemClock } = {}) {
  if (!emitter(child) || !emitter(child.stdout) || !emitter(child.stderr)
    || typeof clock !== 'function') throw new Error('OBSERVATION_ADAPTER_REQUIRED');
  if (child.exitCode != null || child.signalCode != null)
    throw new Error('OBSERVATION_ATTACH_TOO_LATE');
  const description = prepareElectronProcess(prepared, outputBinding, executableBinding,
    options, processDependencies);
  const runId = prepared.manifest.payload.runId;
  const binding = {
    runId, outputBindingDigest: description.outputBindingDigest,
    executableBindingDigest: description.executableBindingDigest,
    launchDescriptionDigest: digest(description),
  };
  const journal = [], subscriptions = [];
  let observer;
  let insufficient = false, disposed = false, lastTime = null, closeSeen = false;
  const record = (type) => {
    if (journal.length >= 128) { insufficient = true; return; }
    let timestamp = null;
    try {
      const time = clock();
      canonical(time);
      if (Object.keys(time).sort().join(',') !== 'monotonicMs,wallTime'
        || typeof time.wallTime !== 'string' || time.wallTime.length !== 24
        || new Date(time.wallTime).toISOString() !== time.wallTime
        || !Number.isSafeInteger(time.monotonicMs) || time.monotonicMs < 0
        || (lastTime && (time.monotonicMs < lastTime.monotonicMs
          || time.wallTime < lastTime.wallTime))) throw new Error();
      timestamp = { wallTime: time.wallTime, monotonicMs: time.monotonicMs };
      lastTime = timestamp;
    } catch { insufficient = true; }
    journal.push({ sequence: journal.length, type, timestamp });
  };
  const listen = (target, event, handler) => {
    subscriptions.push(() => target.removeListener(event, handler));
    target.on(event, handler);
  };
  // Track even partially registered observer listeners so failed attachment rolls back.
  const trackedEmitter = (target) => ({
    on(event, handler) { listen(target, event, handler); },
    removeListener(event, handler) { target.removeListener(event, handler); },
  });
  const adapter = {
    ...trackedEmitter(child), stdout: trackedEmitter(child.stdout), stderr: trackedEmitter(child.stderr),
    get pid() { return child.pid; },
  };
  const detach = () => {
    try { observer?.dispose(); } catch { insufficient = true; }
    for (const remove of subscriptions.splice(0).reverse()) {
      try { remove(); } catch { insufficient = true; }
    }
  };
  const streams = {};
  try {
    observer = observeElectronProcess(adapter, { runId, identity });
    record('attached');
    for (const name of ['stdout', 'stderr']) {
      const state = { hash: createHash('sha256'), bytes: 0, ended: false,
        truncated: false, failed: false };
      streams[name] = state;
      listen(child[name], 'data', (chunk) => {
        if (disposed) return;
        if (closeSeen || state.ended) { insufficient = true; state.failed = true; return; }
        if (state.truncated) return;
        if ((!Buffer.isBuffer(chunk) && typeof chunk !== 'string') || chunk.length > 65536) {
          state.truncated = true; insufficient = true; return;
        }
        const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        if (state.bytes + data.length > 65536) {
          state.truncated = true; insufficient = true; return;
        }
        state.hash.update(data);
        state.bytes += data.length;
      });
      listen(child[name], 'end', () => {
        if (disposed) return;
        record(`${name}-end`);
        if (state.ended || closeSeen) { insufficient = true; state.failed = true; }
        state.ended = true;
      });
      listen(child[name], 'error', () => {
        if (disposed) return;
        state.failed = true; insufficient = true; record(`${name}-error`);
      });
    }
    for (const event of ['spawn', 'error', 'exit', 'close']) {
      listen(child, event, () => {
        if (disposed) return;
        record(event);
        if (event === 'spawn' && (streams.stdout?.ended || streams.stderr?.ended)) {
          // A stream ending before spawn cannot describe a complete lifecycle
          // window. Spawn failure remains distinct because it has no spawn event.
          insufficient = true;
        }
        if (event === 'close') closeSeen = true;
      });
    }
  } catch {
    detach();
    throw new Error('OBSERVATION_ATTACHMENT_FAILED');
  }
  const indicate = (method, event) => {
    if (disposed) throw new Error('OBSERVATION_DISPOSED');
    observer[method]();
    record(event);
  };
  return {
    watchdog() { indicate('watchdog', 'watchdog'); },
    parentTerminationRequested() {
      indicate('parentTerminationRequested', 'parent-termination-request');
    },
    snapshot() {
      const observation = observer.snapshot();
      const streamDigests = Object.fromEntries(Object.entries(streams).map(([name, state]) =>
        [name, {
          bytes: state.bytes, sha256: state.hash.copy().digest('hex'),
          coverage: 'ATTACHMENT_WINDOW_ONLY',
          ended: state.ended, truncated: state.truncated, failed: state.failed,
          captureComplete: closeSeen && state.ended && !state.truncated && !state.failed && !disposed,
        }]));
      const captureComplete = Object.values(streamDigests).every((s) => s.captureComplete);
      const payload = {
        schema: 'aas-electron-observation-evidence/1', binding,
        scope: 'SUPPLIED_PROCESS_ADAPTER_ONLY', runtimeVerification: 'NOT_VERIFIED',
        observation, journal, streams: streamDigests, disposed,
        evidenceStatus: insufficient || observation.insufficient || !captureComplete
          || observation.classification === 'EVIDENCE_INSUFFICIENT'
          ? 'EVIDENCE_INSUFFICIENT' : 'CAPTURED_ADAPTER_EVIDENCE',
        processTree: 'UNKNOWN', externalStop: 'EVIDENCE_INSUFFICIENT',
        executionAuthorized: false, cleanupAuthorized: false, rawArchive: 'NOT_WRITTEN',
        limitations: ['unkeyed-digest-is-not-authentication', 'not-independent-process-identity',
          'adapter-attachment-does-not-prove-process-launch-binding',
          'pre-attachment-events-cannot-be-recovered', 'no-descendant-observation',
          'hashes-are-not-raw-log-archives', 'not-a-complete-EL-17-manifest'],
      };
      // Detached JSON prevents callers from mutating the live journal or binding.
      const detached = JSON.parse(canonical(payload));
      return { payload: detached, integrity: { algorithm: 'sha256', digest: digest(detached) } };
    },
    dispose() {
      if (disposed) return;
      record('disposed');
      disposed = true;
      detach();
    },
  };
}
