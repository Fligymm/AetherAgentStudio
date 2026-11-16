import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseManager } from '../src/electron/main/database/database-manager';
import { createToolRuntime, ToolRuntime } from '../src/electron/main/tools/runtime';
import { observeC1FileEffect } from '../src/electron/main/tools/builtin/c1-file-effect';

const effectId = '00000000-0000-4000-8000-000000000555';
const secondEffectId = '00000000-0000-4000-8000-000000000666';
const requestId = '00000000-0000-4000-8000-000000000777';
const secondRequestId = '00000000-0000-4000-8000-000000000888';
let directory: string;
let effects: string;
let manager: DatabaseManager;
let runtime: ToolRuntime;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'aether-c1-production-'));
  effects = await mkdtemp(join(tmpdir(), 'aether-c1-production-effects-'));
  manager = new DatabaseManager(directory);
  await manager.initialize();
  runtime = new ToolRuntime(manager, { builtins: true, c1EffectDirectory: effects });
});
afterEach(async () => {
  runtime.cancelAll();
  manager.close();
  await rm(directory, { recursive: true, force: true });
  await rm(effects, { recursive: true, force: true });
});

describe('default-disabled C1 production effect tool', () => {
  it('is absent unless the C1 effect directory is explicitly supplied', async () => {
    const disabled = new ToolRuntime(manager, { builtins: true });
    expect(disabled.registry.has('c1.effect')).toBe(false);
    expect(disabled.registry.has('text.normalize')).toBe(true);
  });

  it('registers behind the explicit AAS_C1_EFFECT_TOOL environment flag', async () => {
    const previous = process.env.AAS_C1_EFFECT_TOOL;
    process.env.AAS_C1_EFFECT_TOOL = '1';
    try {
      const enabled = createToolRuntime(manager, { builtins: true });
      expect(enabled.registry.has('c1.effect')).toBe(true);
      expect(enabled.catalog().some((tool) => tool.id === 'c1.effect')).toBe(true);
    } finally {
      if (previous === undefined) delete process.env.AAS_C1_EFFECT_TOOL;
      else process.env.AAS_C1_EFFECT_TOOL = previous;
    }
  });

  it('runs a real Main-only file effect and commits journal/audit', async () => {
    const result = await runtime.executeC1({
      toolId: 'c1.effect', requestId,
      input: { effectId, value: 'bounded C1 effect' },
    });
    expect(result).toMatchObject({ status: 'succeeded', journalStatus: 'committed',
      externalOutcome: 'unknown', executionCompleted: true });
    await expect(observeC1FileEffect(effects, requestId)).resolves.toBe('present');
    expect(runtime.journal.find(requestId)?.state).toBe('committed');
    expect(runtime.audit.findByRequestId(requestId)).toEqual(expect.arrayContaining([
      expect.objectContaining({ toolId: 'c1.effect', reason: 'EXECUTED' }),
    ]));
  });

  it('denies the C1 tool through the zero-permission renderer path', async () => {
    const result = await runtime.execute({
      toolId: 'c1.effect', requestId: secondRequestId,
      input: { effectId: secondEffectId, value: 'must not write' },
    });
    expect(result).toMatchObject({ status: 'denied', reason: 'MISSING_PERMISSION',
      externalOutcome: 'not_started' });
    await expect(observeC1FileEffect(effects, secondRequestId)).resolves.toBe('absent');
  });

  it('does not write before a cooperative cancellation', async () => {
    const pending = runtime.executeC1({
      toolId: 'c1.effect', requestId,
      input: { effectId, value: 'cancelled', delayMs: 200 },
    });
    expect(runtime.cancel(requestId)).toBe('cancelled');
    const result = await pending;
    expect(result).toMatchObject({ status: 'failed', reason: 'EXECUTION_CANCELLED',
      journalStatus: 'failed' });
    await expect(observeC1FileEffect(effects, requestId)).resolves.toBe('absent');
  });

  it('does not return success when the effect completes after the deadline', async () => {
    const result = await runtime.executeC1({
      toolId: 'c1.effect', requestId, timeoutMs: 25,
      input: { effectId, value: 'late', settleDelayMs: 200 },
    });
    expect(result).toMatchObject({ status: 'failed', reason: 'EXECUTION_TIMED_OUT',
      externalOutcome: 'unknown', journalStatus: 'failed' });
    await expect(observeC1FileEffect(effects, requestId)).resolves.toBe('present');
  });

  it('auto-reconciles an open C1 intent from the filesystem at Main startup', async () => {
    expect(runtime.journal.begin(requestId, 'c1.effect', 'a'.repeat(64)))
      .toEqual({ status: 'started' });
    await writeFile(join(effects, `${requestId}.json`),
      JSON.stringify({ effectId: requestId, value: 'recovered' }), 'utf8');
    const recovered = await runtime.recoverC1Effects();
    expect(recovered).toMatchObject({ status: 'C1_RECOVERED' });
    expect(recovered.status === 'C1_RECOVERED' ? recovered.results[0] : null)
      .toMatchObject({ status: 'reconciled', outcome: 'effect_present',
        journalState: 'failed', reason: 'RECONCILED_EFFECT_PRESENT' });
    expect(runtime.journal.find(requestId)).toMatchObject({ state: 'failed',
      reason: 'RECONCILED_EFFECT_PRESENT' });
  });
});