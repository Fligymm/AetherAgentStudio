interface SourceFrame {
  readonly url: string;
  readonly origin: string;
  readonly parent: unknown;
  isDestroyed(): boolean;
}

interface SourceContents {
  readonly mainFrame: SourceFrame;
  isDestroyed(): boolean;
  getURL(): string;
}

export interface IpcSource {
  readonly sender: SourceContents;
  readonly senderFrame: SourceFrame | null;
}

export interface ManagedWindow {
  readonly webContents: SourceContents;
  isDestroyed(): boolean;
}

function matchesDocument(candidate: string, target: URL): boolean {
  const url = new URL(candidate);
  if (url.username || url.password || url.search) return false;
  url.hash = '';
  return url.href === target.href;
}

export function isTrustedSource(
  event: IpcSource,
  windows: Iterable<ManagedWindow>,
  trustedTarget: string,
): boolean {
  try {
    const target = new URL(trustedTarget);
    if (!['http:', 'https:', 'file:'].includes(target.protocol)
      || target.username || target.password || target.search || target.hash) return false;
    const { sender, senderFrame: frame } = event;
    if (sender.isDestroyed() || !frame || frame.isDestroyed() || frame.parent !== null) return false;
    if (frame !== sender.mainFrame) return false;
    const managed = [...windows].some((window) => !window.isDestroyed() && window.webContents === sender);
    if (!managed) return false;
    if (!matchesDocument(frame.url, target) || !matchesDocument(sender.getURL(), target)) return false;
    // File origins are not unique; only the exact trusted document is accepted.
    return target.protocol === 'file:' || frame.origin === target.origin;
  } catch {
    // Frames can disappear during navigation; an uncertain source is never trusted.
    return false;
  }
}
