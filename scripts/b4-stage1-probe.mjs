#!/usr/bin/env node
/* global process, console */
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseManager } from '../dist-electron/electron/main/database/database-manager.js';
import { ConfigurationRepository } from '../dist-electron/electron/main/database/configuration-repository.js';
import { PermissionGrantRepository } from '../dist-electron/electron/main/database/permission-grant-repository.js';
import { createToolRuntime } from '../dist-electron/electron/main/tools/runtime.js';
import { registerWorkspaceMetadataTools }
  from '../dist-electron/electron/main/tools/builtin/workspace-metadata.js';

const resultPath = process.env.AETHER_B4_STAGE1_RESULT;
const profile = process.env.AETHER_B4_STAGE1_PROFILE;
if (!resultPath || !profile) throw new Error('AETHER_B4_STAGE1_RESULT/PROFILE missing');

async function main() {
  await mkdir(profile, { recursive: true });
  const manager = new DatabaseManager(profile);
  await manager.initialize();
  let evidence;
  try {
    const now = new Date().toISOString();
    const modelId = randomUUID();
    new ConfigurationRepository(manager).createModel({
      id: modelId, version: 1, name: 'Stage1 smoke model', providerType: 'openai-compatible',
      baseUrl: 'https://api.example.com/v1', modelName: 'model',
      capabilities: { streaming: false, toolCalling: false },
      createdAt: now, updatedAt: now,
    });
    const agentId = randomUUID();
    manager.getConnection().prepare(`INSERT INTO agent_definitions
      (id, version, model_config_id, definition_json) VALUES (?, 1, ?, '{}')`)
      .run(agentId, modelId);
    const grants = new PermissionGrantRepository(manager);
    grants.setFlag('stage', 1, 'user');
    grants.grant(agentId, 'workspace:read', 0);
    const effective = grants.effective(agentId);
    const root = join(profile, 'agent-workspace');
    await mkdir(join(root, 'docs'), { recursive: true });
    const secret = `STAGE1_SECRET_${randomUUID()}`;
    await writeFile(join(root, 'docs', 'note.txt'), secret);
    const runtime = createToolRuntime(manager);
    registerWorkspaceMetadataTools(runtime.registry, { root });
    const grant = { agentId, permissions: effective.permissions };
    const list = await runtime.executeAgent({ toolId: 'workspace.list',
      input: { path: 'docs' }, requestId: randomUUID() }, undefined, grant);
    const stat = await runtime.executeAgent({ toolId: 'workspace.stat',
      input: { path: 'docs/note.txt' }, requestId: randomUUID() }, undefined, grant);
    const deniedWithoutGrant = await runtime.executeAgent({ toolId: 'workspace.list',
      input: {}, requestId: randomUUID() }, undefined, { agentId, permissions: [] });
    grants.revoke(agentId, 'workspace:read', 'user_revoked', effective.grantVersion);
    const afterRevoke = grants.effective(agentId);
    const deniedAfterRevoke = await runtime.executeAgent({ toolId: 'workspace.list',
      input: {}, requestId: randomUUID() }, undefined,
    { agentId, permissions: afterRevoke.permissions });
    const listData = list.status === 'succeeded' ? list.data : undefined;
    const statData = stat.status === 'succeeded' ? stat.data : undefined;
    const serialized = JSON.stringify({ list, stat });
    evidence = {
      ok: list.status === 'succeeded' && stat.status === 'succeeded'
        && deniedWithoutGrant.status === 'denied' && deniedAfterRevoke.status === 'denied',
      packagedRuntime: true,
      stage: grants.getFlagValue('stage'),
      granted: effective.permissions.includes('workspace:read'),
      deniedWithoutGrant: deniedWithoutGrant.status === 'denied'
        && deniedWithoutGrant.reason === 'MISSING_PERMISSION',
      deniedAfterRevoke: deniedAfterRevoke.status === 'denied'
        && deniedAfterRevoke.reason === 'MISSING_PERMISSION',
      secretAbsent: !serialized.includes(secret),
      listCount: Array.isArray(listData?.entries) ? listData.entries.length : -1,
      statSize: typeof statData?.size === 'number' ? statData.size : -1,
      listStatus: list.status,
      statStatus: stat.status,
    };
  } finally {
    manager.close();
  }
  await writeFile(resultPath, JSON.stringify(evidence));
}

main().catch(async (error) => {
  try {
    await writeFile(resultPath, JSON.stringify({ ok: false,
      error: error instanceof Error ? error.message : 'PROBE_FAILED' }));
  } catch { /* ignore */ }
  process.exitCode = 1;
});