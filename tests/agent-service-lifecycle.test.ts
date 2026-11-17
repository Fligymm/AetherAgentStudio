import { describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { AgentService } from '../src/electron/main/services/agent-service';

const agentId = randomUUID();

function setup(overrides: { version?: number } = {}) {
  const deleteAgent = vi.fn();
  const cancelActiveForAgent = vi.fn().mockReturnValue(['00000000-0000-4000-8000-000000000101',
    '00000000-0000-4000-8000-000000000102']);
  const revokeAllForAgent = vi.fn();
  const deletePending = vi.fn();
  const repository = {
    find: vi.fn().mockReturnValue({ id: agentId, version: overrides.version ?? 3 }),
    delete: deleteAgent,
  };
  const service = new AgentService(repository as never, undefined, {
    runs: { cancelActiveForAgent } as never,
    grants: { revokeAllForAgent } as never,
    pending: { delete: deletePending } as never,
  });
  return { service, deleteAgent, cancelActiveForAgent, revokeAllForAgent, deletePending };
}

describe('AgentService deletion lifecycle', () => {
  it('cancels active runs, revokes grants and deletes pending turns before deleting', () => {
    const { service, deleteAgent, cancelActiveForAgent, revokeAllForAgent, deletePending } = setup();
    expect(service.delete({ id: agentId, expectedVersion: 3 }))
      .toEqual({ ok: true, data: null });
    expect(cancelActiveForAgent).toHaveBeenCalledWith(agentId);
    expect(revokeAllForAgent).toHaveBeenCalledWith(agentId, 'agent_deleted');
    expect(deletePending).toHaveBeenCalledTimes(2);
    expect(deleteAgent).toHaveBeenCalledWith({ id: agentId, expectedVersion: 3 });
    const order = [cancelActiveForAgent.mock.invocationCallOrder[0],
      revokeAllForAgent.mock.invocationCallOrder[0],
      deletePending.mock.invocationCallOrder[0],
      deleteAgent.mock.invocationCallOrder[0]];
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it('does not touch runs or grants on a version conflict', () => {
    const { service, deleteAgent, cancelActiveForAgent, revokeAllForAgent } =
      setup({ version: 4 });
    expect(service.delete({ id: agentId, expectedVersion: 3 }))
      .toMatchObject({ ok: false, error: { code: 'CONFLICT' } });
    expect(cancelActiveForAgent).not.toHaveBeenCalled();
    expect(revokeAllForAgent).not.toHaveBeenCalled();
    expect(deleteAgent).not.toHaveBeenCalled();
  });
});