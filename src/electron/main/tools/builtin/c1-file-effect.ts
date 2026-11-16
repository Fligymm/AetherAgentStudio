import { Buffer } from 'node:buffer';
import { mkdir, open, readFile, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import type { CompletionPort } from '../tool-lifecycle.js';
import type { RegisteredTool, ToolRegistry } from '../tool-registry.js';
import type { TaskSpawner } from '../tool-task-scope.js';

const UUID = z.uuid();

export const c1FileEffectInputSchema = z.strictObject({
  effectId: UUID,
  value: z.string().min(1).max(256),
  delayMs: z.number().int().min(0).max(5000).optional(),
  settleDelayMs: z.number().int().min(0).max(5000).optional(),
});

export const c1FileEffectOutputSchema = z.strictObject({
  effectId: UUID,
  bytes: z.number().int().nonnegative(),
});

export type C1FileEffectInput = z.infer<typeof c1FileEffectInputSchema>;
export type C1FileEffectOutput = z.infer<typeof c1FileEffectOutputSchema>;
export type C1FileEffectState = 'present' | 'absent' | 'invalid';

const EFFECT_DIRECTORY_NAME = 'c1-effects';

export function c1EffectDirectory(userDataPath: string): string {
  return path.join(userDataPath, EFFECT_DIRECTORY_NAME);
}

function effectFile(directory: string, effectId: string): string {
  return path.join(directory, `${effectId}.json`);
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Main-only, default-disabled C1 effect tool. The effect is a bounded JSON file
 * under the fixed userData/c1-effects directory; there is no caller path.
 */
export function createC1FileEffectTool(directory: string): RegisteredTool<
  typeof c1FileEffectInputSchema, C1FileEffectOutput
> {
  if (typeof directory !== 'string' || !path.isAbsolute(directory)) {
    throw new Error('C1_EFFECT_DIRECTORY_INVALID');
  }
  return {
    id: 'c1.effect',
    name: 'C1 file effect',
    description: 'Writes a bounded JSON effect file under the fixed userData/c1-effects directory. C1 evidence only; disabled unless explicitly enabled.',
    inputSchema: c1FileEffectInputSchema,
    outputSchema: c1FileEffectOutputSchema,
    projectOutput: (output: unknown): C1FileEffectOutput => {
      const parsed = c1FileEffectOutputSchema.parse(output);
      return { effectId: parsed.effectId, bytes: parsed.bytes };
    },
    riskLevel: 'low',
    requiredPermissions: ['c1:effect'],
    requiresApproval: false,
    enabled: true,
    lifecycleReview: {
      tasks: 'One registered file-effect task; cleanup removes an uncommitted temporary file.',
      owner: 'C1 file-effect owner',
      rejection: 'No success is reported if the bounded write fails.',
      cancellation: 'Cooperative signal is checked before the write and before completion; late completion is ignored by the lifecycle.',
      cleanup: 'Timer/listener are signal-bound; temporary file is removed in task cleanup.',
      evidence: 'C1 production-effect tests cover success, renderer denial, cancellation, timeout and journal/audit.',
    },
    kind: 'async',
    start: (input: C1FileEffectInput, port: CompletionPort, signal: AbortSignal,
      tasks: TaskSpawner): undefined => {
      const target = effectFile(directory, input.effectId);
      const temporary = `${target}.${tasks.executionId}.tmp`;
      void tasks.spawn(async () => {
        await mkdir(directory, { recursive: true, mode: 0o700 });
        if (input.delayMs) await delay(input.delayMs);
        if (signal.aborted) {
          port.fail();
          port.quiescent();
          return;
        }
        const text = JSON.stringify({ effectId: input.effectId, value: input.value });
        const handle = await open(temporary, 'wx', 0o600);
        try {
          await handle.writeFile(text, 'utf8');
          await handle.sync();
        } finally {
          await handle.close();
        }
        await rename(temporary, target);
        if (input.settleDelayMs) await delay(input.settleDelayMs);
        if (signal.aborted) {
          port.fail();
          port.quiescent();
          return;
        }
        port.complete({ effectId: input.effectId, bytes: Buffer.byteLength(text) });
        port.quiescent();
      }, async () => {
        await rm(temporary, { force: true }).catch(() => undefined);
      });
      return undefined;
    },
  };
}

/** Independent filesystem observation for crash/manual reconciliation. */
export async function observeC1FileEffect(directory: string,
  effectId: string): Promise<C1FileEffectState> {
  let text: string;
  try {
    text = await readFile(effectFile(directory, effectId), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'absent';
    return 'invalid';
  }
  try {
    const parsed = z.strictObject({ effectId: UUID, value: z.string().min(1).max(256) })
      .parse(JSON.parse(text));
    return parsed.effectId === effectId ? 'present' : 'invalid';
  } catch {
    return 'invalid';
  }
}

export function registerC1FileEffectTool(registry: ToolRegistry, directory: string): void {
  registry.register(createC1FileEffectTool(directory));
}