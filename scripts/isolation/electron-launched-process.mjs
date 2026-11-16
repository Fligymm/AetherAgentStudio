/* global queueMicrotask */
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { clearInterval, setInterval } from 'node:timers';

/**
 * Minimal ChildProcess-like adapter for a process launched by the Job Object
 * helper. The helper owns the process handle; this adapter only polls exit
 * status and exposes empty stdio streams to the passive observer.
 */
export function adaptLaunchedProcess({ job, pid, pollMs = 100 }) {
  const child = new EventEmitter();
  child.pid = pid;
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.exitCode = null;
  child.signalCode = null;
  let finished = false;
  const finish = (exitCode) => {
    if (finished) return;
    finished = true;
    clearInterval(timer);
    child.exitCode = exitCode;
    child.stdout.end();
    child.stderr.end();
    child.emit('exit', exitCode, null);
    queueMicrotask(() => child.emit('close', exitCode, null));
  };
  const timer = setInterval(() => {
    void job.status(pid).then((status) => {
      if (!status.running) finish(status.exitCode);
    }).catch(() => finish(null));
  }, pollMs);
  queueMicrotask(() => child.emit('spawn'));
  return child;
}