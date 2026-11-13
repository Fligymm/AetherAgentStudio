import { describe, expect, it } from 'vitest';
import { AGENT_TEMPLATES, assertTemplateBounds } from '../src/renderer/features/agents/agent-templates';
import { AGENT_LIMITS } from '../src/shared/agent-definition';

describe('agent templates', () => {
  it('exposes unique, bounded presets that attach no tools', () => {
    expect(AGENT_TEMPLATES.map((template) => template.id))
      .toEqual(['project-assistant', 'code-reviewer', 'research-summarizer']);
    expect(new Set(AGENT_TEMPLATES.map((template) => template.id)).size).toBe(AGENT_TEMPLATES.length);
    expect(() => assertTemplateBounds(AGENT_TEMPLATES)).not.toThrow();
    for (const template of AGENT_TEMPLATES) {
      expect(template.label.trim()).not.toBe('');
      expect(template.systemPrompt.trim()).not.toBe('');
      expect(template.systemPrompt.length).toBeLessThanOrEqual(AGENT_LIMITS.systemPrompt);
      expect(template.executionConfig.maxToolCalls).toBe(0);
      expect(template.executionConfig.maxIterations).toBeGreaterThanOrEqual(1);
    }
  });

  it('rejects an out-of-bounds preset', () => {
    expect(() => assertTemplateBounds([{
      id: 'oversized', label: 'x', description: '', systemPrompt: 'x'.repeat(AGENT_LIMITS.systemPrompt + 1),
      executionConfig: { maxIterations: 1, timeoutMs: 1000, maxToolCalls: 0 },
    }])).toThrow('AGENT_TEMPLATE_OUT_OF_BOUNDS');
  });
});