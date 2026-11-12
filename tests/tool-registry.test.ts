import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { ToolRegistry, ToolRegistryError, type RegisteredTool } from '../src/electron/main/tools/tool-registry';

const inputSchema = z.strictObject({ value: z.string().min(1).max(20) });
type EchoTool = Extract<RegisteredTool<typeof inputSchema, string>, { kind: 'sync' }>;
const tool = (overrides: Partial<EchoTool> = {}): EchoTool => ({
  id: 'echo',
  name: 'Echo',
  description: 'Returns a bounded value.',
  inputSchema,
  outputSchema: z.string(),
  projectOutput: (value) => value,
  riskLevel: 'low' as const,
  requiredPermissions: [],
  requiresApproval: false,
  enabled: true,
  lifecycleReview: { tasks: 'None', owner: 'Test fixture', rejection: 'No promises',
    cancellation: 'Not supported', cleanup: 'None', evidence: 'Pure bounded echo in this file' },
  kind: 'sync',
  run: vi.fn((input: { value: string }) => input.value),
  ...overrides,
});

describe('ToolRegistry', () => {
  it('registers, queries and lists metadata without exposing execution functions', () => {
    const registry = new ToolRegistry();
    registry.register(tool());
    expect(registry.get('echo').id).toBe('echo');
    expect(registry.list()).toEqual([expect.objectContaining({ id: 'echo', name: 'Echo' })]);
    expect(registry.list()[0]).not.toHaveProperty('execute');
    expect(registry.list()[0]).not.toHaveProperty('run');
    expect(registry.list()[0]).not.toHaveProperty('start');
    expect(registry.list()[0]).not.toHaveProperty('lifecycleReview');
    expect(registry.list()[0]).not.toHaveProperty('projectOutput');
  });

  it('rejects duplicate, malformed and unknown tools', () => {
    const registry = new ToolRegistry();
    registry.register(tool());
    expect(() => registry.register(tool())).toThrowError(new ToolRegistryError('DUPLICATE_TOOL'));
    expect(() => registry.register(tool({ id: 'bad id' }))).toThrowError(new ToolRegistryError('INVALID_DEFINITION'));
    expect(() => registry.get('missing')).toThrowError(new ToolRegistryError('UNKNOWN_TOOL'));
  });

  it('rejects disabled tools at lookup time', () => {
    const registry = new ToolRegistry();
    registry.register(tool({ enabled: false }));
    expect(() => registry.get('echo')).toThrowError(new ToolRegistryError('DISABLED_TOOL'));
  });

  it('requires output validation and an explicit public projection', () => {
    const registry = new ToolRegistry();
    expect(() => registry.register(tool({ outputSchema: undefined } as never))).toThrow('INVALID_DEFINITION');
    expect(() => registry.register(tool({ projectOutput: undefined } as never))).toThrow('INVALID_DEFINITION');
  });

  it('detaches registration metadata from mutable caller references', () => {
    const permissions = ['read'];
    const definition = tool({ requiredPermissions: permissions });
    const registry = new ToolRegistry();
    registry.register(definition);
    permissions.push('write');
    expect(registry.get('echo').requiredPermissions).toEqual(['read']);
    expect(Object.isFrozen(registry.get('echo'))).toBe(true);
    expect(Object.isFrozen(registry.get('echo').lifecycleReview)).toBe(true);
  });

  it('rejects old, mixed, missing and unreviewed lifecycle definitions', () => {
    for (const definition of [
      { ...tool(), execute: () => null },
      { ...tool(), start: () => undefined },
      { ...tool(), kind: 'other' },
      { ...tool(), run: undefined },
      { ...tool(), lifecycleReview: undefined },
      { ...tool(), lifecycleReview: { ...tool().lifecycleReview, evidence: '' } },
    ]) expect(() => new ToolRegistry().register(definition as never)).toThrow('INVALID_DEFINITION');
  });
});
