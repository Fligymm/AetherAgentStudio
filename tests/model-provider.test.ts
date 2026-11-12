import { describe, expect, it } from 'vitest';
import {
  credentialSecretSchema, providerConnectionTestRequestSchema,
  providerConnectionTestResultSchema, providerFailureCodeSchema,
  providerFailureToErrorCode,
} from '../src/shared/model-provider';
import {
  credentialRefSchema, isPermittedModelEndpoint, modelConfigDraftSchema,
} from '../src/shared/model-config';
import {
  errorCodeSchema, failure, publicErrorSchema,
} from '../src/shared/result';

const id = 'a4f3c2b1-1111-4222-8333-444455556666';
const checkedAt = '2026-11-12T01:00:00.000Z';

describe('model provider contracts', () => {
  it('accepts a model id only for a future connection test', () => {
    expect(providerConnectionTestRequestSchema.parse({ modelConfigId: id }))
      .toEqual({ modelConfigId: id });
    for (const input of [
      {}, { modelConfigId: 'bad' }, { modelConfigId: id, baseUrl: 'https://api.example.com' },
      { modelConfigId: id, apiKey: 'secret' },
    ]) {
      expect(providerConnectionTestRequestSchema.safeParse(input).success).toBe(false);
    }
  });

  it('projects a bounded, non-secret connection result', () => {
    const result = {
      providerType: 'openai-compatible' as const,
      modelName: 'model-a',
      latencyMs: 42,
      checkedAt,
    };
    expect(providerConnectionTestResultSchema.parse(result)).toEqual(result);
    for (const invalid of [
      { ...result, latencyMs: -1 },
      { ...result, latencyMs: 600001 },
      { ...result, checkedAt: '2026-11-12T01:00:00Z' },
      { ...result, providerType: 'unknown' },
      { ...result, apiKey: 'secret' },
    ]) {
      expect(providerConnectionTestResultSchema.safeParse(invalid).success).toBe(false);
    }
  });

  it('maps every Main failure to a fixed public error without raw detail', () => {
    for (const code of providerFailureCodeSchema.options) {
      const publicCode = providerFailureToErrorCode[code];
      expect(errorCodeSchema.parse(publicCode)).toBe(publicCode);
      const publicError = failure(publicCode);
      expect(publicError.ok).toBe(false);
      if (!publicError.ok) {
        expect(publicError.error.code).toBe(publicCode);
        expect(publicError.error.message.length).toBeLessThanOrEqual(160);
        expect(publicErrorSchema.safeParse(publicError.error).success).toBe(true);
      }
    }
    expect(Object.values(providerFailureToErrorCode)).not.toContain('INTERNAL_ERROR');
  });

  it('validates credential references and secrets without exposing values', () => {
    expect(credentialRefSchema.parse(`credential:${id}`)).toBe(`credential:${id}`);
    for (const invalid of [
      id, `credential:${id.toUpperCase()}`, 'credential:not-a-uuid', 'credential:',
    ]) {
      expect(credentialRefSchema.safeParse(invalid).success).toBe(false);
    }
    expect(credentialSecretSchema.parse('sk-test-value')).toBe('sk-test-value');
    expect(credentialSecretSchema.parse('a'.repeat(8192)).length).toBe(8192);
    for (const invalid of [
      '', ' secret', 'secret ', 'secret\n', 'secret\tvalue', 'secret\u007fvalue',
      'a'.repeat(8193), 'a\u0000b',
    ]) {
      expect(credentialSecretSchema.safeParse(invalid).success).toBe(false);
    }
  });

  it('keeps the existing model draft endpoint and capability rules intact', () => {
    const draft = {
      name: 'Model', providerType: 'openai-compatible' as const,
      baseUrl: 'https://api.example.com/v1', modelName: 'model',
      capabilities: { streaming: true, toolCalling: false },
    };
    expect(modelConfigDraftSchema.parse(draft)).toEqual(draft);
    expect(isPermittedModelEndpoint('https://api.example.com/v1', 'openai-compatible'))
      .toBe(true);
    expect(isPermittedModelEndpoint('http://localhost:11434', 'ollama')).toBe(true);
    expect(isPermittedModelEndpoint('https://localhost/v1', 'openai-compatible')).toBe(false);
  });
});