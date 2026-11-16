/**
 * P1-2 test-only Main residue probe.
 *
 * This module is copied into an isolated app build and imported by the copied
 * compiled main entry. It is never part of the production source tree. It
 * injects one known residual variant, records what is still present at
 * before-quit/will-quit/exit, and deliberately does not clean anything.
 */
/* global process, setInterval, setImmediate, setTimeout */
import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';

const variant = process.env.AAS_P12_VARIANT ?? 'control';
const outputDirectory = process.env.AAS_P12_OUTPUT;
const state = {
  timer: null,
  listener: null,
  promise: null,
  task: null,
  blocker: false,
  blockerPrevented: false,
};

function write(name, value) {
  if (!outputDirectory) return;
  fs.mkdirSync(outputDirectory, { recursive: true });
  fs.writeFileSync(path.join(outputDirectory, `${variant}-${name}.json`),
    `${JSON.stringify(value, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
}

function content() {
  return {
    timer: state.timer ? { active: state.timer.hasRef() === true } : null,
    listener: state.listener ? {
      emitter: state.listener.emitter,
      event: state.listener.event,
      count: state.listener.target.listenerCount(state.listener.event),
    } : null,
    promise: state.promise ? { pending: state.promise.settled !== true } : null,
    task: state.task ? { active: state.task.active === true } : null,
    blocker: state.blocker,
  };
}

function snapshot(phase, extra = {}) {
  return {
    schema: 'aas-p1-2-residue-probe/1',
    variant,
    phase,
    observedAt: new Date().toISOString(),
    pid: process.pid,
    content: content(),
    ...extra,
  };
}

function inject() {
  if (variant === 'timer') {
    state.timer = setInterval(() => {}, 1000);
  } else if (variant === 'listener') {
    const handler = () => {};
    process.on('p1-2-residual', handler);
    state.listener = { emitter: 'process', event: 'p1-2-residual', handler, target: process };
  } else if (variant === 'promise') {
    const promise = new Promise((resolve) => { state.resolve = resolve; });
    state.promise = { promise, settled: false };
    promise.then(() => { state.promise.settled = true; });
  } else if (variant === 'task') {
    const tick = () => {
      if (state.task.active) state.task.handle = setImmediate(tick);
    };
    state.task = { active: true, handle: setImmediate(tick) };
  } else if (variant === 'blocker') {
    state.blocker = true;
    app.prependListener('before-quit', (event) => {
      state.blockerPrevented = true;
      event.preventDefault();
    });
  } else if (variant !== 'control') {
    throw new Error(`P1_2_UNKNOWN_VARIANT:${variant}`);
  }
  write('armed', snapshot('armed'));
}

app.whenReady().then(() => {
  setTimeout(() => {
    try {
      inject();
      write('ready', snapshot('ready'));
    } catch (error) {
      write('error', { schema: 'aas-p1-2-residue-probe/1', variant,
        phase: 'inject-error', message: String(error?.message ?? error).slice(0, 1024) });
    }
  }, 1000);
});

app.on('before-quit', () => {
  write('before-quit', snapshot('before-quit', { blockerPrevented: state.blockerPrevented }));
});

app.on('will-quit', () => {
  write('will-quit', snapshot('will-quit'));
});

process.on('exit', (code) => {
  write('exit', snapshot('exit', { exitCode: code }));
});