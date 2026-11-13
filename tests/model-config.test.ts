import { describe, expect, it } from 'vitest';
import {
  modelConfigDraftSchema, modelConfigSchema, publicModelConfigSchema,
  modelConfigUpdateRequestSchema, projectModelConfig,
} from '../src/shared/model-config';

const id = 'a311a656-dca7-4923-ae9e-a3b3850661be';
const draft = () => ({
  name: 'Cloud', providerType: 'openai-compatible' as const,
  baseUrl: 'https://api.example.com/v1', modelName: 'model-name',
  capabilities: { streaming: true, toolCalling: false },
});
const stored = () => ({
  ...draft(), id, version: 1,
  createdAt: '2026-11-12T01:00:00.000Z', updatedAt: '2026-11-12T01:00:00.000Z',
});

describe('model configuration contracts', () => {
  it('accepts cloud configuration and preserves model identifiers', () => {
    expect(modelConfigDraftSchema.parse(draft())).toEqual(draft());
    expect(modelConfigDraftSchema.parse({ ...draft(), modelName: 'namespace/model:tag' }).modelName)
      .toBe('namespace/model:tag');
  });

  it.each([
    'http://localhost:11434', 'http://127.0.0.1:11434/', 'http://[::1]:11434',
    'https://localhost:11434',
  ])('accepts explicit Ollama loopback %s', (baseUrl) => {
    expect(modelConfigDraftSchema.safeParse({
      ...draft(), providerType: 'ollama', baseUrl,
    }).success).toBe(true);
  });

  it.each([
    'http://api.example.com/v1', 'https://127.0.0.1', 'https://[::1]',
    'https://localhost', 'https://service.local', 'https://a.internal', 'https://a.lan',
    'https://a.home', 'https://a.test', 'https://a.invalid',
    'file:///private', '//api.example.com', 'ftp://api.example.com',
    'https://user:password@api.example.com', 'https://@api.example.com',
    'https://api.example.com?key=private', 'https://api.example.com#private',
    'https://api.example.com?', 'https://api.example.com#',
    'https://api.example.com/%2e%2e', 'https://api.example.com\\private',
    'https://api.example.com/\n', ' https://api.example.com',
    'https://api.example.com:99999', 'https://api.example.com./v1',
    'https://-api.example.com', 'https://api..example.com', 'https://2130706433',
    'https://0x7f000001', 'https://api.example.com/path.secret',
    'https://api.example.com/../v1', 'https://api.example.com/./v1',
    'https://api.example.com/' + 'x'.repeat(1800) + '.',
    'https://api.example.com/' + 'x'.repeat(2048),
  ])('rejects unsafe or unsupported cloud syntax (%#)', (baseUrl) => {
    expect(modelConfigDraftSchema.safeParse({ ...draft(), baseUrl }).success).toBe(false);
  });

  it.each([
    'http://remote.example.com:11434', 'http://192.168.1.2:11434',
    'http://127.1:11434', 'http://2130706433:11434', 'http://0x7f000001:11434',
    'http://127.0.0.2:11434', 'http://localhost.evil.com:11434',
    'http://localhost:11434/api', 'http://localhost:0', 'http://localhost:65536',
    'http://user@localhost:11434', 'http://localhost:11434?key=private',
    'http://[::ffff:127.0.0.1]:11434',
    'http://localhost:11434/api/..', 'http://localhost:11434/.',
  ])('rejects non-explicit Ollama destinations (%#)', (baseUrl) => {
    expect(modelConfigDraftSchema.safeParse({
      ...draft(), providerType: 'ollama', baseUrl,
    }).success).toBe(false);
  });

  it.each([
    { name: ' ' }, { name: 'x'.repeat(101) }, { modelName: '' },
    { modelName: ' model' }, { modelName: 'model\n' }, { modelName: 'x'.repeat(201) },
    { providerType: 'other' }, { capabilities: { streaming: true } },
    { capabilities: { streaming: 'true', toolCalling: false } },
    { capabilities: { streaming: true, toolCalling: false, approved: true } },
    { apiKey: 'private' }, { credentialRef: `credential:${id}` },
    { permissions: ['all'] }, { id }, { version: 1 }, { approved: true },
  ])('rejects invalid draft or privileged fields (%#)', (patch) => {
    expect(modelConfigDraftSchema.safeParse({ ...draft(), ...patch }).success).toBe(false);
  });

  it.each(Object.keys(draft()))('requires draft field %s', (field) => {
    const data: Record<string, unknown> = draft();
    delete data[field];
    expect(modelConfigDraftSchema.safeParse(data).success).toBe(false);
  });

  it('projects a detached public record with credential visibility only', () => {
    const data = { ...stored(), credentialRef: `credential:${id}` };
    expect(modelConfigSchema.parse(data)).toEqual(data);
    const projected = projectModelConfig(data);
    expect(projected).toEqual({ ...stored(), credentialBound: true });
    expect(publicModelConfigSchema.safeParse(data).success).toBe(false);
    expect(publicModelConfigSchema.safeParse({ ...stored(), credentialBound: false }).success)
      .toBe(true);
    expect(publicModelConfigSchema.safeParse({ ...stored(), credentialBound: 'true' }).success)
      .toBe(false);
    expect(publicModelConfigSchema.safeParse({
      ...stored(), credentialBound: false, credentialRef: `credential:${id}`,
    }).success).toBe(false);
    data.capabilities.streaming = false;
    expect(projected.capabilities.streaming).toBe(true);
    expect(projected.credentialBound).toBe(true);
    expect(JSON.stringify(projected)).not.toContain('credentialRef');
    expect(JSON.stringify(projected)).not.toContain('credential:');
  });

  it.each(['private', 'sk-private', '../store', `credential:${id.toUpperCase()}`,
    'credential:00000000-0000-0000-0000-000000000001'])(
    'rejects invalid credential references (%#)', (credentialRef) => {
      expect(modelConfigSchema.safeParse({ ...stored(), credentialRef }).success).toBe(false);
    },
  );

  it.each([
    { id: 'invalid' }, { version: 0 }, { version: 2147483648 },
    { createdAt: '2026-02-30T01:00:00.000Z' },
    { updatedAt: '2026-11-11T01:00:00.000Z' },
    { updatedAt: '2026-11-12T01:00:00Z' }, { apiKey: 'private' },
  ])('rejects invalid storage metadata (%#)', (patch) => {
    expect(modelConfigSchema.safeParse({ ...stored(), ...patch }).success).toBe(false);
  });

  it('requires a bounded expected version without accepting credential changes', () => {
    const request = { id, expectedVersion: 1, draft: draft() };
    expect(modelConfigUpdateRequestSchema.parse(request)).toEqual(request);
    for (const expectedVersion of [undefined, 0, 1.5, 2147483647])
      expect(modelConfigUpdateRequestSchema.safeParse({ ...request, expectedVersion }).success)
        .toBe(false);
    expect(modelConfigUpdateRequestSchema.safeParse({
      ...request, credentialRef: `credential:${id}`,
    }).success).toBe(false);
  });
});
