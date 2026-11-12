import { EventEmitter } from 'node:events';
import type { WebContents } from 'electron';
import { describe, expect, it, vi } from 'vitest';
import { allowsDocumentNavigation, installPagePolicy } from '../src/electron/main/page-policy';
import { pageCsp } from '../src/shared/page-csp';

const targets = ['http://127.0.0.1:5173/', 'file:///D:/Aether%20Studio/dist/renderer/index.html'];

describe('document policy (pure rules and structural event mocks)', () => {
  it.each(targets)('allows the configured document and anchors: %s', (target) => {
    expect(allowsDocumentNavigation(target, target)).toBe(true);
    expect(allowsDocumentNavigation(`${target}#main-content`, target)).toBe(true);
    expect(allowsDocumentNavigation(`${target}?other=1`, target)).toBe(false);
  });

  it.each(['https://example.com/', 'about:blank', 'not a URL'])('denies unconfigured destinations: %s', (url) => {
    for (const target of targets) expect(allowsDocumentNavigation(url, target)).toBe(false);
  });

  it('fails closed for invalid configuration', () => {
    expect(allowsDocumentNavigation(targets[0], 'invalid')).toBe(false);
  });

  it.each(['will-navigate', 'will-frame-navigate', 'will-redirect'])('binds %s to the policy', (name) => {
    const contents = Object.assign(new EventEmitter(), { setWindowOpenHandler: vi.fn() });
    installPagePolicy(contents as unknown as WebContents, targets[0]);
    const event = { url: targets[0], isMainFrame: true, preventDefault: vi.fn() };
    contents.emit(name, event);
    expect(event.preventDefault).not.toHaveBeenCalled();
    contents.emit(name, { ...event, isMainFrame: false });
    expect(event.preventDefault).toHaveBeenCalledOnce();
    contents.emit(name, { ...event, url: 'https://example.com/' });
    expect(event.preventDefault).toHaveBeenCalledTimes(2);
  });

  it('denies new windows and webview attachment', () => {
    const contents = Object.assign(new EventEmitter(), { setWindowOpenHandler: vi.fn() });
    installPagePolicy(contents as unknown as WebContents, targets[0]);
    expect(contents.setWindowOpenHandler.mock.calls[0][0]()).toEqual({ action: 'deny' });
    const event = { preventDefault: vi.fn() };
    contents.emit('will-attach-webview', event);
    expect(event.preventDefault).toHaveBeenCalledOnce();
  });
});

describe('page CSP', () => {
  it('keeps production offline and excludes inline script permissions', () => {
    const csp = pageCsp();
    expect(csp).toContain("connect-src 'none'");
    expect(csp).toContain("frame-src 'none'");
    expect(csp).toContain("form-action 'none'");
    expect(csp).not.toMatch(/unsafe-|nonce-|ws:|\*/);
  });

  it('limits development additions to nonce and local HMR', () => {
    const csp = pageCsp('test-nonce');
    expect(csp).toContain("script-src 'self' 'nonce-test-nonce'");
    expect(csp).toContain("style-src 'self' 'nonce-test-nonce'");
    expect(csp).toContain("connect-src 'self' ws://127.0.0.1:5173");
    expect(csp).not.toMatch(/unsafe-|\*/);
  });
});
