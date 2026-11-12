import { StringDecoder } from 'node:string_decoder';
import { Buffer } from 'node:buffer';
import { canonical } from './infrastructure.mjs';

// Passive adapter only. No timers, kill calls, process enumeration, or cleanup.
export function observeElectronProcess(child, { runId, identity = null } = {}) {
  if (typeof runId !== 'string' || !/^[a-zA-Z0-9-]{1,80}$/u.test(runId))
    throw new Error('RUN_ID_REQUIRED');
  canonical(identity);
  if (identity !== null && (Object.keys(identity).sort().join(',') !== 'creationIdentity,parentPid,pid'
    || !Number.isSafeInteger(identity.pid) || identity.pid <= 0
    || !Number.isSafeInteger(identity.parentPid) || identity.parentPid <= 0
    || typeof identity.creationIdentity !== 'string'
    || !/^[a-zA-Z0-9:.-]{1,128}$/u.test(identity.creationIdentity)))
    throw new Error('INVALID_PROCESS_IDENTITY');
  identity = identity === null ? null : JSON.parse(canonical(identity));
  const state = { runId, identity, observedPid: null, events: [], spawn: false, error: false,
    exit: null, close: null, watchdog: false, parentTermination: false,
    insufficient: false };
  const subscriptions = [];
  const record = (type) => {
    if (state.events.length < 128) state.events.push({ sequence: state.events.length, type });
    else state.insufficient = true;
  };
  const listen = (emitter, event, callback) => {
    emitter.on(event, callback);
    subscriptions.push(() => emitter.removeListener(event, callback));
  };
  const streams = {};
  for (const name of ['stdout', 'stderr']) {
    const stream = { bytes: 0, lines: 0, partial: '', ended: false, exceeded: false,
      protocolClaims: { QUIESCENT: 0, DRAINED: 0, STOPPED: 0 } };
    streams[name] = stream;
    const decoder = new StringDecoder('utf8');
    const line = (text) => {
      stream.lines++;
      // Exact bounded markers only. Arbitrary log text is neither retained nor trusted.
      if (Object.hasOwn(stream.protocolClaims, text)) stream.protocolClaims[text]++;
    };
    const append = (text) => {
      const parts = (stream.partial + text).split('\n');
      stream.partial = parts.pop();
      for (const part of parts) line(part.replace(/\r$/u, ''));
      if (stream.partial.length > 4096 || parts.some((part) => part.length > 4096)) {
        stream.exceeded = true; stream.partial = ''; state.insufficient = true;
      }
    };
    if (!child[name]) { state.insufficient = true; continue; }
    listen(child[name], 'data', (chunk) => {
      if (stream.ended) { state.insufficient = true; return; }
      if (stream.exceeded) return;
      if ((!Buffer.isBuffer(chunk) && typeof chunk !== 'string')
        || chunk.length > 65536) {
        stream.exceeded = true; state.insufficient = true; return;
      }
      const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      if (stream.bytes + data.length > 65536) {
        stream.exceeded = true; state.insufficient = true; return;
      }
      stream.bytes += data.length;
      append(decoder.write(data));
    });
    listen(child[name], 'end', () => {
      if (stream.ended) { state.insufficient = true; return; }
      stream.ended = true;
      append(decoder.end());
      // Partial lines remain counted as incomplete, never as protocol claims.
    });
    listen(child[name], 'error', () => { state.insufficient = true; record(`${name}-error`); });
  }
  listen(child, 'spawn', () => {
    record('spawn');
    if (state.spawn || state.error || state.exit || state.close) state.insufficient = true;
    state.spawn = true;
    if (Number.isSafeInteger(child.pid) && child.pid > 0) state.observedPid = child.pid;
    else state.insufficient = true;
    if (identity && child.pid !== identity.pid) state.insufficient = true;
  });
  listen(child, 'error', () => {
    record('error');
    if (state.error || state.exit || state.close) state.insufficient = true;
    state.error = true; // Do not store untrusted error messages or paths.
  });
  const terminal = (kind, code, signal) => {
    record(kind);
    if (state[kind]) { state.insufficient = true; return; }
    if (!(code === null || (Number.isInteger(code) && code >= -2147483648 && code <= 0xffffffff))
      || !(signal === null || (typeof signal === 'string' && /^SIG[A-Z0-9]{1,16}$/u.test(signal)))
      || (code !== null && signal !== null)
      || (code === null && signal === null && !(kind === 'close' && state.error && !state.spawn)))
      state.insufficient = true;
    // Store only validated primitives, never caller-controlled objects.
    state[kind] = { code: Number.isInteger(code) && code >= -2147483648 && code <= 0xffffffff
      ? code : null,
      signal: typeof signal === 'string' && /^SIG[A-Z0-9]{1,16}$/u.test(signal) ? signal : null };
    if (kind === 'exit' && (!state.spawn || state.close)) state.insufficient = true;
  };
  listen(child, 'exit', (code, signal) => terminal('exit', code, signal));
  listen(child, 'close', (code, signal) => terminal('close', code, signal));
  return {
    watchdog() {
      if (state.exit || state.close) state.insufficient = true;
      state.watchdog = true; record('watchdog');
    },
    parentTerminationRequested() {
      if (state.exit || state.close) state.insufficient = true;
      state.parentTermination = true; record('parent-termination-request');
    },
    snapshot() {
      const matches = state.exit && state.close && canonical(state.exit) === canonical(state.close);
      let classification = 'EVIDENCE_INSUFFICIENT';
      if (!state.insufficient) {
        if (state.watchdog) classification = 'TIMEOUT';
        else if (state.parentTermination) classification = 'PARENT_TERMINATION';
        else if (state.error && !state.spawn && !state.exit && state.close)
          classification = 'SPAWN_FAILURE';
        else if (state.spawn && !state.error && matches)
          classification = state.exit.code === 0 && state.exit.signal === null
            ? 'NATURAL_EXIT' : 'ABNORMAL_EXIT';
      }
      return JSON.parse(JSON.stringify({ ...state, classification,
        streamSummary: Object.fromEntries(Object.entries(streams).map(([name, s]) =>
          [name, { bytes: s.bytes, lines: s.lines, partialLine: s.partial.length > 0,
            ended: s.ended, exceeded: s.exceeded, protocolClaims: s.protocolClaims }])),
        processTree: 'UNKNOWN', externalStop: 'EVIDENCE_INSUFFICIENT',
        cleanupAuthorized: false,
        limitations: ['no-descendant-observer', 'identity-is-supplied-not-independently-verified',
          'exit-close-and-protocol-claims-are-not-tree-stop-proof'] }));
    },
    dispose() { for (const unsubscribe of subscriptions.splice(0)) unsubscribe(); },
  };
}
