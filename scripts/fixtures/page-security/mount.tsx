import { createRoot } from 'react-dom/client';
import { Probe } from './Probe';

const host = document.createElement('div');
host.id = 'hmr-test-host';
document.body.append(host);
const root = createRoot(host);
root.render(<Probe />);

export function dispose() {
  root.unmount();
  host.remove();
}
