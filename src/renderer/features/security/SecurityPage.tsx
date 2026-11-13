import { FileLock2, LockKeyhole, ShieldAlert, ShieldCheck } from 'lucide-react';
import { Button, Card, EmptyState, PageHeader, StatusBadge } from '../../components/ui';
export function SecurityPage() {
  return <><PageHeader title="Security" description="Permissions belong to the system, not to a prompt."
    action={<StatusBadge tone="warning">Internal only · Not wired</StatusBadge>} />
    <h2 className="section-heading">Planned security boundaries</h2>
    <p className="availability-note">Policy, approval and audit services exist in the main process but are not connected to a runtime or this interface. These are design boundaries, not active protections.</p>
    <div className="card-grid">
      <Card title="Deny by default" icon={LockKeyhole}><p>Future calls must pass the policy engine. Errors must never grant access.</p></Card>
      <Card title="Scoped file access" icon={FileLock2}><p>Future operations must stay inside authorized directories.</p></Card>
      <Card title="Explicit approvals" icon={ShieldAlert}><p>Future approvals must bind to a specific operation, target and scope.</p></Card>
    </div>
    <h2 className="section-heading">Approval queue</h2>
    <EmptyState icon={ShieldCheck} title="Approvals are not connected" description="The approval service and audit storage exist in the main process, but no approval queue is wired to this interface.">
      <Button disabled aria-describedby="approval-note">Review approvals</Button></EmptyState>
    <p className="availability-note" id="approval-note">Approval decisions and policy editing are unavailable in this prototype.</p></>;
}
