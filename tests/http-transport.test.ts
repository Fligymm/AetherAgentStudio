import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import {
  HttpTransportError, NodeHttpTransport, type HttpRequest,
} from '../src/electron/main/providers/http-transport';

type Handler = (request: IncomingMessage, response: ServerResponse) => void;

const servers: Array<ReturnType<typeof createServer>> = [];

async function listen(handler: Handler): Promise<{ port: number; url: string }> {
  const server = createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address() as AddressInfo;
  return { port: address.port, url: `http://127.0.0.1:${address.port}` };
}

function request(url: string, overrides: Partial<HttpRequest> = {}): HttpRequest {
  return {
    url: new URL(url),
    method: 'GET',
    headers: { Accept: 'application/json' },
    addresses: [{ address: '127.0.0.1', family: 4 }],
    timeoutMs: 1000,
    maxResponseBytes: 64 * 1024,
    ...overrides,
  };
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => {
    server.close(() => resolve());
  })));
});

describe('pinned HTTP transport', () => {
  it('connects to the resolved address while preserving the original Host header', async () => {
    const { port } = await listen((incoming, response) => {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({
        host: incoming.headers.host,
        path: incoming.url,
        authorization: incoming.headers.authorization,
      }));
    });
    const transport = new NodeHttpTransport();
    const response = await transport.request(request(
      `http://provider.example.test:${port}/v1/models?probe=1`,
      { headers: { Authorization: 'Bearer test-token' } },
    ));
    expect(response.status).toBe(200);
    expect(JSON.parse(response.body.toString('utf8'))).toEqual({
      host: `provider.example.test:${port}`,
      path: '/v1/models?probe=1',
      authorization: 'Bearer test-token',
    });
  });

  it('sends a bounded POST body to the pinned address with an exact content length', async () => {
    const chunks: Buffer[] = [];
    const { url } = await listen((incoming, response) => {
      incoming.on('data', (chunk: Buffer) => chunks.push(chunk));
      incoming.on('end', () => {
        response.writeHead(200, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({
          method: incoming.method,
          contentType: incoming.headers['content-type'],
          contentLength: incoming.headers['content-length'],
        }));
      });
    });
    const body = Buffer.from(JSON.stringify({ prompt: 'AETHER_OK' }), 'utf8');
    const response = await new NodeHttpTransport().request(request(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
    }));
    expect(JSON.parse(response.body.toString('utf8'))).toEqual({
      method: 'POST',
      contentType: 'application/json',
      contentLength: String(body.length),
    });
    expect(Buffer.concat(chunks).toString('utf8')).toBe(body.toString('utf8'));
  });

  it('rejects POST bodies that are missing, oversized or attached to GET', async () => {
    const transport = new NodeHttpTransport();
    for (const input of [
      request('http://127.0.0.1:1', { method: 'POST' }),
      request('http://127.0.0.1:1', { method: 'POST', body: Buffer.alloc(0) }),
      request('http://127.0.0.1:1', { method: 'POST', body: Buffer.alloc(64 * 1024 + 1) }),
      request('http://127.0.0.1:1', { body: Buffer.from('not-allowed') }),
    ]) {
      await expect(transport.request(input)).rejects.toMatchObject({
        name: 'HttpTransportError', code: 'NETWORK',
      });
    }
  });

  it('returns a redirect without following it', async () => {
    let requests = 0;
    const { url } = await listen((incoming, response) => {
      requests += 1;
      response.writeHead(302, { Location: 'http://127.0.0.1:1/should-not-be-visited' });
      response.end('redirect');
    });
    const response = await new NodeHttpTransport().request(request(url));
    expect(response.status).toBe(302);
    expect(requests).toBe(1);
  });

  it('maps an inactive response to a fixed timeout', async () => {
    const { url } = await listen(() => {
      // Intentionally never respond.
    });
    const operation = new NodeHttpTransport().request(request(url, { timeoutMs: 25 }));
    await expect(operation).rejects.toMatchObject({
      name: 'HttpTransportError', code: 'TIMEOUT',
    });
  });

  it('maps an abort to cancellation without exposing the URL', async () => {
    const { url } = await listen(() => {
      // Intentionally never respond.
    });
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 10);
    try {
      await new NodeHttpTransport().request(request(url, {
        timeoutMs: 1000, signal: controller.signal,
      }));
      throw new Error('Expected cancellation.');
    } catch (error) {
      expect(error).toBeInstanceOf(HttpTransportError);
      const failure = error as HttpTransportError;
      expect(failure.code).toBe('CANCELLED');
      expect(failure.message).toBe('The model request was cancelled.');
      expect(failure.message).not.toContain(url);
    }
  });

  it('rejects a response larger than the configured limit', async () => {
    const { url } = await listen((_incoming, response) => {
      response.writeHead(200);
      response.end('x'.repeat(1024));
    });
    await expect(new NodeHttpTransport().request(request(url, {
      maxResponseBytes: 32,
    }))).rejects.toMatchObject({
      name: 'HttpTransportError', code: 'RESPONSE_TOO_LARGE',
    });
  });

  it('maps connection refusal to a fixed network failure', async () => {
    const { port, url } = await listen((_incoming, response) => response.end('ok'));
    await new Promise<void>((resolve) => servers.splice(0).forEach((server) => {
      server.close(() => resolve());
    }));
    await expect(new NodeHttpTransport().request(request(url))).rejects.toMatchObject({
      name: 'HttpTransportError', code: 'NETWORK',
    });
    expect(port).toBeGreaterThan(0);
  });

  it('maps invalid header values to a fixed network failure', async () => {
    const { url } = await listen((_incoming, response) => response.end('ok'));
    await expect(new NodeHttpTransport().request(request(url, {
      headers: { Authorization: 'Bearer bad\nvalue' },
    }))).rejects.toMatchObject({
      name: 'HttpTransportError', code: 'NETWORK',
      message: 'The model provider is unavailable.',
    });
  });

  it('rejects missing addresses and invalid limits before opening a socket', async () => {
    const transport = new NodeHttpTransport();
    await expect(transport.request(request('http://127.0.0.1:1', {
      addresses: [],
    }))).rejects.toMatchObject({ code: 'NETWORK' });
    await expect(transport.request(request('http://127.0.0.1:1', {
      addresses: [{ address: 'provider.example.test', family: 4 }],
    }))).rejects.toMatchObject({ code: 'NETWORK' });
    await expect(transport.request(request('http://127.0.0.1:1', {
      addresses: [{ address: '127.0.0.1', family: 6 }],
    }))).rejects.toMatchObject({ code: 'NETWORK' });
    await expect(transport.request(request('http://127.0.0.1:1', {
      timeoutMs: 0,
    }))).rejects.toMatchObject({ code: 'NETWORK' });
    await expect(transport.request(request('http://127.0.0.1:1', {
      maxResponseBytes: 0,
    }))).rejects.toMatchObject({ code: 'NETWORK' });
  });
});