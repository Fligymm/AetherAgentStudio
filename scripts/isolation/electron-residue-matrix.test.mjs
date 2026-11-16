import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyVariant, expectedResidual } from './electron-residue-matrix.mjs';

const content = (overrides = {}) => ({
  timer: null, listener: null, promise: null, task: null, blocker: false, ...overrides,
});

test('recognizes each injected residual type', () => {
  assert.equal(expectedResidual('timer', content({ timer: { active: true } })), true);
  assert.equal(expectedResidual('listener', content({ listener: { count: 1 } })), true);
  assert.equal(expectedResidual('promise', content({ promise: { pending: true } })), true);
  assert.equal(expectedResidual('task', content({ task: { active: true } })), true);
  assert.equal(expectedResidual('blocker', content({ blocker: true })), true);
  assert.equal(expectedResidual('control', content()), false);
});

test('control classification requires a clean exit and no residuals', () => {
  const clean = classifyVariant('control', {
    beforeQuit: { content: content() }, forced: false, exit: { exitCode: 0 },
  });
  assert.equal(clean.status, 'CONTROL_CLEAN');
  assert.equal(classifyVariant('control', {
    beforeQuit: { content: content() }, forced: false, exit: { exitCode: 1 },
  }).status, 'CONTROL_DIRTY');
});

test('injected variants must be observed at quit and never claim app cleanup', () => {
  const observed = classifyVariant('timer', {
    armed: { content: content({ timer: { active: true } }) },
    beforeQuit: { content: content({ timer: { active: true } }) },
    forced: false, exit: { exitCode: 0 },
  });
  assert.equal(observed.status, 'RESIDUAL_DETECTED_AT_QUIT');
  assert.equal(observed.detected, true);
  assert.equal(observed.cleanedByApp, false);
  const absent = classifyVariant('timer', {
    armed: { content: content() }, beforeQuit: { content: content() },
    forced: false, exit: { exitCode: 0 },
  });
  assert.equal(absent.status, 'RESIDUAL_NOT_DETECTED');
});

test('blocker is only accepted when before-quit was prevented and force-terminated', () => {
  const blocked = classifyVariant('blocker', {
    beforeQuit: { blockerPrevented: true }, forced: true,
  });
  assert.equal(blocked.status, 'BLOCKED_QUIT_SCENE_RETAINED');
  assert.equal(classifyVariant('blocker', {
    beforeQuit: { blockerPrevented: false }, forced: true,
  }).status, 'BLOCKER_NOT_OBSERVED');
});