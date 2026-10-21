import { useEffect, useRef, type ReactNode } from 'react';
import { FlaskConical } from 'lucide-react';
import { SidebarNav } from '../components/SidebarNav';
import { StatusBadge } from '../components/ui';
import { routes, type Navigate, type PageId } from './routes';
export function AppShell({ page, navigate, compact, reduceMotion, version, children }: {
  page: PageId; navigate: Navigate; compact: boolean; reduceMotion: boolean; version?: string; children: ReactNode;
}) {
  const main = useRef<HTMLElement>(null);
  const previousPage = useRef(page);
  useEffect(() => {
    if (previousPage.current !== page) {
      main.current?.querySelector<HTMLElement>('h1')?.focus();
      previousPage.current = page;
    }
  }, [page]);
  function changePage(next: PageId) {
    if (next !== page) navigate(next);
  }
  return <div className="app-shell" data-density={compact ? 'compact' : 'comfortable'} data-reduce-motion={reduceMotion}>
    <a className="skip-link" href="#main-content">Skip to content</a>
    <aside className="sidebar"><div className="brand">
      <img src={new URL('../assets/aether-mark.svg', import.meta.url).href} width="36" height="36" alt="" />
      <div><strong>Aether</strong><span>AGENT STUDIO</span></div></div>
      <div className="workspace">Personal workspace<small>Local UI prototype</small></div>
      <p className="nav-caption">WORKSPACE</p><SidebarNav page={page} navigate={changePage} />
      <footer className="sidebar-footer"><StatusBadge>Prototype build</StatusBadge>
        <span>{version ? `v${version}` : 'Version unavailable'}</span><small>No services connected</small></footer>
    </aside>
    <div className="workspace-main"><div className="topbar"><span>Workspace / {routes.find((route) => route.id === page)!.label}</span>
      <span className="prototype-label"><FlaskConical size={14} aria-hidden="true" /> UI prototype</span></div>
      <main id="main-content" tabIndex={-1} ref={main}>{children}</main>
      <footer className="workspace-footer"><span>Aether Agent Studio</span><span>No runtime connected</span></footer>
    </div>
  </div>;
}
