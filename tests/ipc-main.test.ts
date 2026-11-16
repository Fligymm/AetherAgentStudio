import { describe, expect, it, vi } from 'vitest';
import { appInfoRequestSchema, appInfoSchema } from '../src/shared/ipc';
import { failure } from '../src/shared/result';
import { createRequestHandler, IpcFailure } from '../src/electron/main/ipc/handle-request';
import { isTrustedSource, type IpcSource } from '../src/electron/main/ipc/trusted-source';

const development = 'http://127.0.0.1:5173/';
const production = 'file:///D:/Aether%20Studio/dist/renderer/index.html';
const info = { name: 'Aether Agent Studio', version: '0.1.0' };
const secret = 'C:\\private\\database.sqlite sk-sensitive-test-token\nprivate-stack';

function source(target = development) {
  const frame = { url: target, origin: new URL(target).origin, parent: null, isDestroyed: vi.fn(() => false) };
  const contents = { mainFrame: frame, getURL: vi.fn(() => frame.url), isDestroyed: vi.fn(() => false) };
  const window = { webContents: contents, isDestroyed: vi.fn(() => false) };
  const event: IpcSource = { sender: contents, senderFrame: frame };
  return { frame, contents, window, event, windows: [window] };
}

describe('IPC source guard (structural mocks, not Electron isolation tests)', () => {
  it.each([development, production])('accepts only the managed main document: %s', (target) => {
    const fixture = source(target);
    expect(isTrustedSource(fixture.event, fixture.windows, target)).toBe(true);
    fixture.frame.url += '#main-content';
    expect(isTrustedSource(fixture.event, fixture.windows, target)).toBe(true);
  });

  it('rejects an unmanaged window even at the correct URL', () => {
    const fixture = source();
    expect(isTrustedSource(fixture.event, source().windows, development)).toBe(false);
  });

  it('rejects missing, replaced, and child frames even at the correct URL', () => {
    const fixture = source();
    for (const frame of [null, { ...fixture.frame }, { ...fixture.frame, parent: fixture.frame }]) {
      expect(isTrustedSource({ sender: fixture.contents, senderFrame: frame }, fixture.windows, development)).toBe(false);
    }
  });

  it.each(['window', 'contents', 'frame'] as const)('rejects a destroyed %s', (part) => {
    const fixture = source();
    fixture[part].isDestroyed.mockReturnValue(true);
    expect(isTrustedSource(fixture.event, fixture.windows, development)).toBe(false);
  });

  it.each([
    'http://127.0.0.1:5173.evil.example/',
    'http://127.0.0.1:5174/',
    'http://localhost:5173/',
    'https://127.0.0.1:5173/',
    'http://127.0.0.1:5173/other.html',
    'http://127.0.0.1:5173/?query=1',
    'http://user:password@127.0.0.1:5173/',
    'http://127.0.0.1:5173@evil.example/',
    'https://example.com/',
    'about:blank',
    'data:text/html,untrusted',
    'blob:http://127.0.0.1:5173/untrusted',
    'not a url',
  ])('rejects an unexpected page: %s', (url) => {
    const fixture = source();
    fixture.frame.url = url;
    expect(isTrustedSource(fixture.event, fixture.windows, development)).toBe(false);
  });

  it('checks both the sender document and the actual frame origin', () => {
    const fixture = source();
    fixture.contents.getURL.mockReturnValue('http://127.0.0.1:5173/unexpected');
    expect(isTrustedSource(fixture.event, fixture.windows, development)).toBe(false);
    fixture.contents.getURL.mockReturnValue(development);
    fixture.frame.origin = 'https://example.com';
    expect(isTrustedSource(fixture.event, fixture.windows, development)).toBe(false);
  });

  it.each([
    'file:///D:/Aether%20Studio/dist/renderer/other.html',
    'file:///D:/Aether%20Studio/dist/renderer/index.html?query=1',
    'file://server/D:/Aether%20Studio/dist/renderer/index.html',
  ])('does not trust all file URLs with the same null origin: %s', (url) => {
    const fixture = source(production);
    fixture.frame.url = url;
    expect(isTrustedSource(fixture.event, fixture.windows, production)).toBe(false);
  });

  it('fails closed when Electron frame access throws', () => {
    const fixture = source();
    fixture.contents.getURL.mockImplementation(() => { throw new Error(secret); });
    expect(isTrustedSource(fixture.event, fixture.windows, development)).toBe(false);
  });

  it.each(['data:text/html,test', `${development}?query=1`, 'not a target'])('rejects an invalid trusted target: %s', (target) => {
    const fixture = source();
    expect(isTrustedSource(fixture.event, fixture.windows, target)).toBe(false);
  });
});

function handler() {
  const fixture = source();
  const execute = vi.fn(() => info);
  const diagnose = vi.fn();
  const isAllowed = vi.fn((event: IpcSource) => isTrustedSource(event, fixture.windows, development));
  const invoke = createRequestHandler({
    isAllowed, requestSchema: appInfoRequestSchema, responseSchema: appInfoSchema, execute, diagnose,
  });
  return { ...fixture, execute, diagnose, isAllowed, invoke };
}

describe('Main request boundary', () => {
  it('runs a valid request and validates its output', async () => {
    const test = handler();
    expect(await test.invoke(test.event)).toEqual({ ok: true, data: info });
    expect(test.execute).toHaveBeenCalledExactlyOnceWith([], test.event);
    expect(test.diagnose).not.toHaveBeenCalled();
  });

  it.each([undefined, null, 1, '', {}, { secret }, ['arbitrary-channel']])('rejects extra arguments: %j', async (arg) => {
    const test = handler();
    expect(await test.invoke(test.event, arg)).toEqual(failure('VALIDATION_ERROR'));
    expect(test.execute).not.toHaveBeenCalled();
  });

  it('checks source before arguments and never calls the handler for forbidden sources', async () => {
    const test = handler();
    expect(await test.invoke(source().event, secret)).toEqual(failure('FORBIDDEN'));
    expect(test.execute).not.toHaveBeenCalled();
    expect(test.diagnose).toHaveBeenCalledWith({
      requestId: expect.any(String), code: 'FORBIDDEN', stage: 'source',
    });
  });

  it('denies a source check exception rather than granting access', async () => {
    const test = handler();
    test.isAllowed.mockImplementation(() => { throw new Error(secret); });
    expect(await test.invoke(test.event)).toEqual(failure('FORBIDDEN'));
    expect(test.execute).not.toHaveBeenCalled();
  });

  it('does not run the handler for a same-origin child frame', async () => {
    const test = handler();
    const child = { ...test.frame, parent: test.frame };
    expect(await test.invoke({ sender: test.contents, senderFrame: child })).toEqual(failure('FORBIDDEN'));
    expect(test.execute).not.toHaveBeenCalled();
  });

  it.each(['VALIDATION_ERROR', 'FORBIDDEN', 'NOT_FOUND', 'CONFLICT', 'DATABASE_ERROR', 'INTERNAL_ERROR'] as const)(
    'maps a known application failure to %s', async (code) => {
      const test = handler();
      test.execute.mockImplementation(() => { throw new IpcFailure(code); });
      expect(await test.invoke(test.event)).toEqual(failure(code));
    },
  );

  it('does not trust a thrown object claiming to be a known failure', async () => {
    const test = handler();
    test.execute.mockImplementation(() => { throw { code: 'NOT_FOUND', message: secret }; });
    expect(await test.invoke(test.event)).toEqual(failure('INTERNAL_ERROR'));
  });

  it('sanitizes unexpected exceptions in both responses and diagnostics', async () => {
    const test = handler();
    test.execute.mockImplementation(() => { throw new Error(secret); });
    expect(await test.invoke(test.event)).toEqual(failure('INTERNAL_ERROR'));
    expect(test.diagnose).toHaveBeenCalledWith({
      requestId: expect.any(String), code: 'INTERNAL_ERROR', stage: 'handler',
    });
    expect(JSON.stringify(test.diagnose.mock.calls)).not.toContain(secret);
    expect(test.diagnose.mock.calls[0][0].requestId).toMatch(/^[\da-f-]{36}$/);
  });

  it('also sanitizes asynchronous failures', async () => {
    const diagnose = vi.fn();
    const invoke = createRequestHandler({
      isAllowed: () => true, requestSchema: appInfoRequestSchema, responseSchema: appInfoSchema,
      execute: async () => { throw new Error(secret); }, diagnose,
    });
    expect(await invoke(null)).toEqual(failure('INTERNAL_ERROR'));
    expect(JSON.stringify(diagnose.mock.calls)).not.toContain(secret);
  });

  it('classifies invalid service output as internal rather than blaming user input', async () => {
    const test = handler();
    test.execute.mockReturnValue({ name: '', version: secret });
    expect(await test.invoke(test.event)).toEqual(failure('INTERNAL_ERROR'));
    expect(test.diagnose).toHaveBeenCalledWith({
      requestId: expect.any(String), code: 'INTERNAL_ERROR', stage: 'response',
    });
  });

  it('does not let diagnostic failures alter a denied result', async () => {
    const test = handler();
    test.diagnose.mockImplementation(() => { throw new Error(secret); });
    expect(await test.invoke(source().event)).toEqual(failure('FORBIDDEN'));
    expect(test.execute).not.toHaveBeenCalled();
  });
});
