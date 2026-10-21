import { routes, type Navigate, type PageId } from '../app/routes';
export function SidebarNav({ page, navigate }: { page: PageId; navigate: Navigate }) {
  return <nav aria-label="Main navigation">{routes.map(({ id, label, icon: Icon }) =>
    <button type="button" key={id} className="nav-item" aria-current={page === id ? 'page' : undefined} onClick={() => navigate(id)}>
      <Icon size={18} aria-hidden="true" /><span>{label}</span></button>)}</nav>;
}
