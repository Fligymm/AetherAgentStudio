import { useEffect, useState } from 'react';
import { FileLock2, LockKeyhole, ShieldAlert, ShieldCheck } from 'lucide-react';
import { Button, Card, EmptyState, PageHeader, StatusBadge } from '../../components/ui';
import type { ApprovalPublic } from '../../../shared/approval';
import type { PermissionGrantEvent, PermissionGrantView } from '../../../shared/permission';

export function SecurityPage() {
  const [approvals, setApprovals] = useState<readonly ApprovalPublic[]>([]);
  const [unavailable, setUnavailable] = useState(false);
  const [error, setError] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = async () => {
    const api = window.aether;
    if (!api || typeof api.listApprovals !== 'function') {
      setUnavailable(true);
      return;
    }
    const result = await api.listApprovals({ limit: 20, status: 'pending' });
    if (result.ok) { setApprovals(result.data); setUnavailable(false); }
    else { setUnavailable(true); setApprovals([]); }
  };

  useEffect(() => {
    let active = true;
    const api = window.aether;
    if (!api || typeof api.listApprovals !== 'function') {
      queueMicrotask(() => { if (active) setUnavailable(true); });
      return () => { active = false; };
    }
    void api.listApprovals({ limit: 20, status: 'pending' }).then((result) => {
      if (!active) return;
      if (result.ok) { setApprovals(result.data); setUnavailable(false); }
      else { setUnavailable(true); setApprovals([]); }
    }).catch(() => { if (active) setUnavailable(true); });
    return () => { active = false; };
  }, []);

  const resolve = async (id: string, decision: 'approved' | 'denied') => {
    const api = window.aether;
    if (!api || typeof api.resolveApproval !== 'function') return;
    setError(false);
    setStatus(null);
    setBusy(true);
    try {
      const result = await api.resolveApproval({ id, decision });
      if (!result.ok) {
        setError(true);
        await refresh();
        return;
      }
      if (decision === 'approved') {
        let note = 'Approval recorded.';
        if (typeof api.findApprovalRun === 'function') {
          // The pending queue maps the approval back to its Run without exposing
          // the tool input. One approval is consumed at a time.
          const linked = await api.findApprovalRun({ approvalId: result.data.id });
          if (linked.ok && typeof api.resumeModelRun === 'function') {
            const resumed = await api.resumeModelRun({
              runId: linked.data.runId, approvalId: result.data.id,
            });
            if (!resumed.ok) {
              note = 'Approval recorded, but the Run could not be resumed.';
            } else if (resumed.data.run.status === 'awaiting_approval') {
              const after = await api.findApprovalRun({ approvalId: result.data.id });
              const remaining = after.ok
                ? after.data.approvals.filter((approval) => !approval.completed).length
                : 0;
              note = remaining > 0
                ? `Approval applied. ${remaining} more approval${remaining === 1 ? '' : 's'} still required for this Run.`
                : 'Approval applied. The Run is still waiting for approval.';
            } else if (resumed.data.run.status === 'succeeded') {
              note = 'Approval applied. The Run finished successfully.';
            } else {
              note = `Approval applied. The Run is ${resumed.data.run.status}.`;
            }
          }
        } else if (typeof api.resumeModelRun === 'function') {
          // Older preload without linked-run discovery: best-effort legacy path.
          await api.resumeModelRun({ runId: result.data.requestId, approvalId: result.data.id });
        }
        setStatus(note);
      } else {
        let note = 'Denial recorded.';
        if (typeof api.findApprovalRun === 'function') {
          const linked = await api.findApprovalRun({ approvalId: result.data.id });
          if (linked.ok && typeof api.resumeModelRun === 'function') {
            // A denied call cannot run. Resuming with the denied approval lets
            // the executor fail closed and clears the pending queue instead of
            // leaving the Run awaiting forever.
            const resumed = await api.resumeModelRun({
              runId: linked.data.runId, approvalId: result.data.id,
            });
            if (resumed.ok && resumed.data.run.status === 'failed') {
              note = 'Denial recorded. The Run failed.';
            } else if (!resumed.ok) {
              note = 'Denial recorded, but the Run could not be updated.';
            }
          }
        }
        setStatus(note);
      }
      await refresh();
    } finally {
      setBusy(false);
    }
  };

  return <><PageHeader title="Security" description="Permissions belong to the system, not to a prompt."
    action={<StatusBadge tone="warning">Local approval queue</StatusBadge>} />
    <h2 className="section-heading">Planned security boundaries</h2>
    <p className="availability-note">Policy, approval and audit services exist in the main process. The approval queue below is local and only accepts explicit approve/deny decisions.</p>
    <div className="card-grid">
      <Card title="Deny by default" icon={LockKeyhole}><p>Future calls must pass the policy engine. Errors must never grant access.</p></Card>
      <Card title="Scoped file access" icon={FileLock2}><p>Future operations must stay inside authorized directories.</p></Card>
      <Card title="Explicit approvals" icon={ShieldAlert}><p>Future approvals must bind to a specific operation, target and scope.</p></Card>
    </div>
    <PermissionPanel />
    <h2 className="section-heading">Approval queue</h2>
    {approvals.length === 0
      ? <EmptyState icon={ShieldCheck} title={unavailable ? 'Approvals are not connected' : 'No pending approvals'}
        description={unavailable
          ? 'The approval store is unavailable. No approval decision can be fabricated.'
          : 'No tool call is waiting for an approval decision.'} />
      : <section aria-label="Pending approvals" className="tool-catalog">
        <p className="availability-note">Approving binds the decision to the stored request. The underlying tool execution remains subject to the runtime and journal.</p>
        <ul>
          {approvals.map((approval) => <li key={approval.id}>
            <div><strong>{approval.toolId}</strong> <code>{approval.id}</code></div>
            <p>Request {approval.requestId} · expires {new Date(approval.expiresAt).toLocaleString()}</p>
            {approval.preview && <p>{Object.entries(approval.preview)
              .map(([key, value]) => `${key}: ${String(value)}`).join(' · ')}</p>}
            <div>
              <Button disabled={busy} onClick={() => void resolve(approval.id, 'approved')}>Approve</Button>
              <Button disabled={busy} variant="danger" onClick={() => void resolve(approval.id, 'denied')}>Deny</Button>
            </div>
          </li>)}
        </ul>
      </section>}
    {error && <p role="alert" className="availability-note">Approval decision was not applied.</p>}
    {status && <p role="status" aria-live="polite" className="availability-note">{status}</p>}
  </>;
}

function PermissionPanel() {
  const [agents, setAgents] = useState<readonly { id: string; name: string }[]>([]);
  const [agentId, setAgentId] = useState('');
  const [view, setView] = useState<PermissionGrantView | null>(null);
  const [stage, setStage] = useState(0);
  const [busy, setBusy] = useState(false);
  const [events, setEvents] = useState<readonly PermissionGrantEvent[]>([]);
  const [restartRequired, setRestartRequired] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    const api = window.aether;
    if (!api || typeof api.getToolStage !== 'function') return;
    let active = true;
    void api.getToolStage().then((result) => {
      if (active && result.ok) setStage(result.data.stage);
    }).catch(() => undefined);
    if (typeof api.listAgents === 'function') {
      void api.listAgents({ limit: 20 }).then((result) => {
        if (active && result.ok) setAgents(result.data.items.map((agent) => ({
          id: agent.id, name: agent.name,
        })));
      }).catch(() => undefined);
    }
    return () => { active = false; };
  }, []);

  const load = async (id: string) => {
    const api = window.aether;
    if (!api || typeof api.listAgentPermissions !== 'function') return;
    const result = await api.listAgentPermissions({ agentId: id });
    if (result.ok) { setView(result.data); setStage(result.data.stage); }
    else setNote('Permissions could not be loaded.');
    if (typeof api.listAgentPermissionEvents === 'function') {
      const history = await api.listAgentPermissionEvents({ agentId: id, limit: 20 });
      setEvents(history.ok ? history.data : []);
    }
  };

  const toggle = async (permission: 'workspace:read' | 'workspace:write', granted: boolean) => {
    const api = window.aether;
    if (!api || !view || typeof api.setAgentPermission !== 'function') return;
    setBusy(true); setNote(null);
    try {
      const existing = view.grants.find((grant) => grant.permission === permission);
      const result = await api.setAgentPermission({ agentId: view.agentId,
        permission, granted, expectedGrantVersion: existing?.grantVersion ?? 0 });
      if (result.ok) {
        setView(result.data);
        if (typeof api.listAgentPermissionEvents === 'function') {
          const history = await api.listAgentPermissionEvents({
            agentId: result.data.agentId, limit: 20,
          });
          setEvents(history.ok ? history.data : []);
        }
      } else setNote('Permission change failed. Refresh and retry.');
    } finally { setBusy(false); }
  };

  const changeStage = async (next: number) => {
    const api = window.aether;
    if (!api || typeof api.setToolStage !== 'function') return;
    setBusy(true); setNote(null);
    try {
      const result = await api.setToolStage({ stage: next });
      if (result.ok) { setStage(result.data.stage); setRestartRequired(true);
        setNote('Stage saved. Restart the application to register Stage 1 tools.'); }
      else setNote('Stage change failed.');
    } finally { setBusy(false); }
  };

  const workspaceRead = view?.effectivePermissions.includes('workspace:read') ?? false;
  const workspaceWrite = view?.effectivePermissions.includes('workspace:write') ?? false;
  return <>
    <h2 className="section-heading">Tool permissions</h2>
    <p className="availability-note">Stage 1 is metadata; Stage 2 adds create-only writes with per-call approval. Grants are explicit; restart after changing stage. B4 general tools remain closed.</p>
    <label htmlFor="permission-agent">Agent
      <select id="permission-agent" value={agentId} disabled={busy}
        onChange={(event) => { setAgentId(event.target.value); void load(event.target.value); }}>
        <option value="">Select an agent</option>
        {agents.map((agent) => <option key={agent.id} value={agent.id}>{agent.name}</option>)}
      </select>
    </label>
    <label htmlFor="permission-stage">Stage
      <select id="permission-stage" value={stage} disabled={busy}
        onChange={(event) => void changeStage(Number(event.target.value))}>
        <option value={0}>0 — default off</option>
        <option value={1}>1 — workspace metadata</option>
        <option value={2}>2 — workspace writes</option>
      </select>
    </label>
    {view && <label htmlFor="permission-workspace-read">
      <input id="permission-workspace-read" type="checkbox" checked={workspaceRead}
        disabled={busy} onChange={(event) => void toggle('workspace:read', event.target.checked)} />
      Allow workspace:read (metadata only)
    </label>}
    {view && <label htmlFor="permission-workspace-write">
      <input id="permission-workspace-write" type="checkbox" checked={workspaceWrite}
        disabled={busy} onChange={(event) => void toggle('workspace:write', event.target.checked)} />
      Allow workspace:write (create-only, per-call approval)
    </label>}
    {restartRequired && <p role="alert" className="availability-note">Restart required: the current Main process has not registered tools for the new stage.</p>}
    {note && <p role="status" className="availability-note">{note}</p>}
    {events.length > 0 && <div className="agent-form-wide">
      <h3>Recent permission events</h3>
      <ul className="agent-list">
        {events.map((event) => <li key={event.id}>
          {event.action} · {event.permission} · {new Date(event.createdAt).toLocaleString()}
        </li>)}
      </ul>
    </div>}
  </>;
}
