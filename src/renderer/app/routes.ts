import { Bot, Boxes, History, LayoutDashboard, Plug, Settings2, ShieldCheck } from 'lucide-react';

export const routes = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard },
  { id: 'agents', label: 'Agents', icon: Bot },
  { id: 'runs', label: 'Runs', icon: History },
  { id: 'models', label: 'Models', icon: Boxes },
  { id: 'tools', label: 'Tools', icon: Plug },
  { id: 'security', label: 'Security', icon: ShieldCheck },
  { id: 'settings', label: 'Settings', icon: Settings2 },
] as const;
export type PageId = typeof routes[number]['id'];
export type Navigate = (page: PageId) => void;
