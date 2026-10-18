import { useEffect, useState, type ReactElement } from 'react';

const navItems = ['Overview', 'Agents', 'Runs', 'Models', 'Tools', 'Security'];

export function App(): ReactElement {
  const [active, setActive] = useState('Overview');
  const [appVersion, setAppVersion] = useState('local workspace');

  useEffect(() => { void window.aether?.getAppInfo().then((info) => setAppVersion(`v${info.version}`)); }, []);

  return <div className="shell">
    <aside className="sidebar">
      <div className="brand"><div className="brand-mark">A</div><div><strong>Aether</strong><span>Agent Studio</span></div></div>
      <div className="workspace-label">WORKSPACE</div><div className="workspace">Personal workspace <span>⌄</span></div>
      <nav>{navItems.map((item) => <button className={active === item ? 'nav-item active' : 'nav-item'} key={item} onClick={() => setActive(item)}><span className="nav-icon">{item === 'Overview' ? '⌂' : item === 'Agents' ? '✦' : item === 'Runs' ? '◷' : item === 'Models' ? '◈' : item === 'Tools' ? '⌘' : '◌'}</span>{item}</button>)}</nav>
      <div className="sidebar-footer"><div className="status-dot" />Local workspace<br /><small>{appVersion}</small></div>
    </aside>
    <main className="content"><header><div><div className="eyebrow">{active.toUpperCase()}</div><h1>{active === 'Overview' ? 'Good evening, builder.' : active}</h1></div><button className="avatar">AS</button></header>
      {active === 'Overview' ? <><section className="hero"><div><div className="eyebrow accent">AETHER WORKSPACE</div><h2>Build agents that<br /><em>think with purpose.</em></h2><p>Design, test, and orchestrate your AI workflows from one focused desktop workspace.</p><button className="primary" onClick={() => setActive('Agents')}>Create your first agent <span>→</span></button></div><div className="hero-orbit"><div className="orbit-ring ring-one" /><div className="orbit-ring ring-two" /><div className="core">✦</div></div></section><section className="section-heading"><div><h3>Workspace pulse</h3><span>Everything is ready for your first build.</span></div><button className="text-button" onClick={() => setActive('Runs')}>View activity →</button></section><div className="cards"><article><div className="card-icon teal">✦</div><h4>Agents</h4><strong>0</strong><span>No agents yet</span></article><article><div className="card-icon violet">◷</div><h4>Runs this week</h4><strong>0</strong><span>Ready when you are</span></article><article><div className="card-icon amber">◈</div><h4>Model connections</h4><strong>0</strong><span>Connect a provider</span></article></div></> : <section className="empty-view"><div className="empty-icon">{active === 'Agents' ? '✦' : '◌'}</div><h2>{active} is ready for setup</h2><p>This foundation is intentionally local and safe. Connect the next capability when you are ready.</p><button className="primary" onClick={() => setActive('Overview')}>Back to overview</button></section>}
    </main>
  </div>;
}
