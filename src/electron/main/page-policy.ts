import type { WebContents } from 'electron';

export function allowsDocumentNavigation(candidate: string, trustedTarget: string): boolean {
  try {
    const target = new URL(trustedTarget);
    const url = new URL(candidate);
    if (!['http:', 'https:', 'file:'].includes(target.protocol)
      || target.username || target.password || target.search || target.hash) return false;
    if (url.username || url.password || url.search) return false;
    url.hash = '';
    return url.href === target.href;
  } catch {
    return false;
  }
}

export function installPagePolicy(contents: WebContents, trustedTarget: string): void {
  const guard = (event: { url: string; isMainFrame: boolean; preventDefault(): void }) => {
    if (!event.isMainFrame || !allowsDocumentNavigation(event.url, trustedTarget)) {
      event.preventDefault();
    }
  };
  contents.on('will-navigate', guard);
  contents.on('will-frame-navigate', guard);
  contents.on('will-redirect', guard);
  contents.on('will-attach-webview', (event) => event.preventDefault());
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
}
