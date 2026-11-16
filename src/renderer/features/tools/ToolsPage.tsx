import { useEffect, useState } from 'react';
import { ArrowRight, Plug, Plus } from 'lucide-react';
import type { Navigate } from '../../app/routes';
import { Button, EmptyState, PageHeader } from '../../components/ui';
import type { ToolCatalogEntry } from '../../../shared/ipc';

export function ToolsPage({ navigate }: { navigate: Navigate }) {
  const [tools, setTools] = useState<readonly ToolCatalogEntry[]>([]);
  const [catalogUnavailable, setCatalogUnavailable] = useState(false);

  useEffect(() => {
    let active = true;
    const api = window.aether;
    if (!api) {
      queueMicrotask(() => { if (active) setCatalogUnavailable(true); });
      return () => { active = false; };
    }
    void api.listTools().then((result) => {
      if (!active) return;
      if (result.ok) setTools(result.data);
      else setCatalogUnavailable(true);
    }).catch(() => {
      if (active) setCatalogUnavailable(true);
    });
    return () => { active = false; };
  }, []);

  return <><PageHeader title="Tools" description="Explicit capabilities. Constrained access."
    action={<Button icon={Plus} disabled aria-describedby="tools-note">Register tool</Button>} />
    {tools.length === 0
      ? <EmptyState icon={Plug} title="No tools registered" description={catalogUnavailable
        ? 'The tool catalog is unavailable. No tool can be invoked from this interface.'
        : 'The main process has internal registry and policy services, but no tool is registered or invocable from this interface.'}>
        <Button icon={ArrowRight} onClick={() => navigate('security')}>Review Security</Button>
      </EmptyState>
      : <section aria-label="Registered tool catalog" className="tool-catalog">
        <p className="availability-note">Read-only catalog. Execution is not exposed in this page.</p>
        <ul>
          {tools.map((tool) => <li key={tool.id}>
            <div><strong>{tool.name}</strong> <code>{tool.id}</code></div>
            <p>{tool.description}</p>
            <dl>
              <div><dt>Risk</dt><dd>{tool.riskLevel}</dd></div>
              <div><dt>Permissions</dt><dd>{tool.requiredPermissions.length === 0
                ? 'None' : tool.requiredPermissions.join(', ')}</dd></div>
              <div><dt>Approval</dt><dd>{tool.requiresApproval ? 'Required' : 'Not required'}</dd></div>
              <div><dt>Status</dt><dd>{tool.enabled ? 'Enabled' : 'Disabled'}</dd></div>
            </dl>
          </li>)}
        </ul>
      </section>}
    <p className="availability-note" id="tools-note">Registration requires a validated schema, risk classification and permission checks. This page does not execute tools.</p></>;
}