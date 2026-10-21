import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { AlertCircle, LoaderCircle, type LucideIcon } from 'lucide-react';

export function Button({ icon: Icon, variant = 'secondary', children, ...props }:
  ButtonHTMLAttributes<HTMLButtonElement> & { icon?: LucideIcon; variant?: 'primary' | 'secondary' | 'ghost' | 'danger' }) {
  return <button type="button" className={`button button-${variant}`} {...props}>
    {Icon && <Icon size={16} aria-hidden="true" />}{children}</button>;
}
export function PageHeader({ title, description, action }: { title: string; description: string; action?: ReactNode }) {
  return <header className="page-header"><div><p className="eyebrow">AETHER / WORKSPACE</p>
    <h1 tabIndex={-1}>{title}</h1><p>{description}</p></div>{action}</header>;
}
export function Card({ title, icon: Icon, children }: { title: string; icon: LucideIcon; children: ReactNode }) {
  return <article className="card"><Icon size={20} aria-hidden="true" /><h3>{title}</h3>{children}</article>;
}
export function StatusBadge({ children, tone = 'neutral' }: { children: ReactNode; tone?: 'neutral' | 'success' | 'warning' | 'danger' }) {
  return <span className={`status-badge status-${tone}`}><span aria-hidden="true" />{children}</span>;
}
export function EmptyState({ icon: Icon, title, description, children }: { icon: LucideIcon; title: string; description: string; children?: ReactNode }) {
  return <section className="empty-state" aria-label={title}><div className="empty-symbol"><Icon size={28} aria-hidden="true" /></div>
    <h2>{title}</h2><p>{description}</p>{children && <div className="empty-actions">{children}</div>}</section>;
}
export function LoadingState() {
  return <div className="inline-state" role="status"><LoaderCircle className="spinner" size={18} aria-hidden="true" />Loading application details</div>;
}
export function ErrorState({ retry }: { retry: () => void }) {
  return <div className="error-state"><p role="alert"><AlertCircle size={18} aria-hidden="true" />Application details could not be loaded.</p><Button onClick={retry}>Retry</Button></div>;
}
export function FormField({ label, htmlFor, description, children }: { label: string; htmlFor: string; description: string; children: ReactNode }) {
  return <div className="form-field"><div><label htmlFor={htmlFor}>{label}</label><p id={`${htmlFor}-description`}>{description}</p></div>{children}</div>;
}
