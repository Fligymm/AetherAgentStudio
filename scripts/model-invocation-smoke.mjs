#!/usr/bin/env node
/**
 * Real local Ollama smoke for the built Main-process invocation path.
 * It exercises ModelInvocationService -> provider adapter -> pinned transport.
 * The prompt is fixed, the model must already be installed, and no credential,
 * URL, raw provider body or full prompt is printed.
 */
import { randomUUID } from 'node:crypto';
import console from 'node:console';
import process from 'node:process';
import { NodeHttpTransport } from '../dist-electron/electron/main/providers/http-transport.js';
import { createProviderMap } from '../dist-electron/electron/main/providers/provider-adapters.js';
import { ModelInvocationService } from '../dist-electron/electron/main/services/model-invocation-service.js';

const baseUrl = process.env.AETHER_OLLAMA_URL ?? 'http://127.0.0.1:11434';
const modelName = process.env.AETHER_TEST_MODEL ?? 'qwen2.5:3b';
const modelId = randomUUID();
const model = {
  id: modelId,
  version: 1,
  name: 'Local smoke candidate',
  providerType: 'ollama',
  baseUrl,
  modelName,
  capabilities: { streaming: false, toolCalling: false },
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
};

const service = new ModelInvocationService(
  { findModel: (id) => id === modelId ? model : undefined },
  { get: async () => undefined },
  createProviderMap(new NodeHttpTransport()),
);

const started = Date.now();
const result = await service.invoke({
  modelConfigId: modelId,
  prompt: 'Reply with exactly AETHER_OK and nothing else.',
});

if (!result.ok) {
  console.error(`Local model invocation smoke failed with fixed code: ${result.error.code}`);
  process.exit(1);
}

const text = result.data.text.trim();
const summary = {
  ok: true,
  providerType: result.data.providerType,
  modelName: result.data.modelName,
  responseMatched: text.includes('AETHER_OK'),
  truncated: result.data.truncated,
  responseChars: result.data.text.length,
  latencyMs: result.data.latencyMs,
  wallMs: Date.now() - started,
};
console.log(JSON.stringify(summary, null, 2));
if (!summary.responseMatched) {
  console.error('The installed model did not return the fixed AETHER_OK probe text.');
  process.exit(1);
}