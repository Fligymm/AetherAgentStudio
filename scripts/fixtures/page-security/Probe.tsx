import { useState } from 'react';
import './probe.css';

export function Probe() {
  const [count, setCount] = useState(0);
  return <section id="hmr-probe">
    <span data-marker>before-update</span>
    <button onClick={() => setCount(count + 1)}>Count {count}</button>
  </section>;
}
