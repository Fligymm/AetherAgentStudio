import { useEffect, useState } from 'react';
import { FileLock2, LockKeyhole, ShieldAlert, ShieldCheck } from 'lucide-react';
import { Button, Card, EmptyState, PageHeader, StatusBadge } from '../../components/ui';
import type { ApprovalPublic } from '../../../shared/approval';

export function SecurityPage() {
  const [approvals, setApprovals] = useState<readonly ApprovalPublic[]>([]);
  const [unavailable, setUnavailable] = useState(false);
  const [error, setError] = useState(false);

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
    const result = await api.resolveApproval({ id, decision });
    if (result.ok) {
      if (decision === 'approved' && typeof api.resumeModelRun === 'function') {
        await api.resumeModelRun({ runId: result.data.requestId, approvalId: result.data.id });
      }
      await refresh();
    }
    else setError(true);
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
            <div>
              <Button onClick={() => void resolve(approval.id, 'approved')}>Approve</Button>
              <Button variant="danger" onClick={() => void resolve(approval.id, 'denied')}>Deny</Button>
            </div>
          </li>)}
        </ul>
      </section>}
    {error && <p role="alert" className="availability-note">Approval decision was not applied.</p>}
  </>;
}