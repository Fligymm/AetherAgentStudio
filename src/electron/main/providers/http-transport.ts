import { Buffer } from 'node:buffer';
import { request as httpRequest, type ClientRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';
import type { HostAddress } from './endpoint-policy.js';

export type HttpTransportErrorCode =
  | 'TIMEOUT'
  | 'CANCELLED'
  | 'NETWORK'
  | 'RESPONSE_TOO_LARGE';

const ERROR_MESSAGES: Record<HttpTransportErrorCode, string> = {
  TIMEOUT: 'The model request timed out.',
  CANCELLED: 'The model request was cancelled.',
  NETWORK: 'The model provider is unavailable.',
  RESPONSE_TOO_LARGE: 'The model response was too large.',
};

/** Fixed transport failure; no raw socket, TLS or provider detail is retained. */
export class HttpTransportError extends Error {
  constructor(readonly code: HttpTransportErrorCode) {
    super(ERROR_MESSAGES[code]);
    this.name = 'HttpTransportError';
  }
}

export const MAX_HTTP_REQUEST_BYTES = 64 * 1024;

export interface HttpRequest {
  readonly url: URL;
  readonly method: 'GET' | 'POST';
  readonly headers: Readonly<Record<string, string>>;
  /** Resolved addresses from endpoint-policy; the first address is pinned. */
  readonly addresses: readonly HostAddress[];
  readonly timeoutMs: number;
  readonly maxResponseBytes: number;
  /** Main-only bounded JSON body; never supplied by the Renderer. */
  readonly body?: Buffer;
  readonly signal?: AbortSignal;
}

export interface HttpResponse {
  readonly status: number;
  readonly body: Buffer;
}

export interface HttpTransport {
  request(input: HttpRequest): Promise<HttpResponse>;
}

function servername(url: URL): string {
  const hostname = url.hostname;
  return hostname.startsWith('[') && hostname.endsWith(']')
    ? hostname.slice(1, -1)
    : hostname;
}

/**
 * Minimal GET transport that connects to a pre-resolved address rather than
 * letting the socket resolve the hostname again. The original host is retained
 * in the Host header and TLS SNI. Redirects are never followed; a 3xx response
 * is returned to the adapter for fixed rejection. No proxy or connection reuse
 * is used.
 */
export class NodeHttpTransport implements HttpTransport {
  async request(input: HttpRequest): Promise<HttpResponse> {
    return new Promise<HttpResponse>((resolve, reject) => {
      if (input.signal?.aborted) {
        reject(new HttpTransportError('CANCELLED'));
        return;
      }
      if (!Number.isInteger(input.timeoutMs) || input.timeoutMs < 1
        || !Number.isInteger(input.maxResponseBytes) || input.maxResponseBytes < 1) {
        reject(new HttpTransportError('NETWORK'));
        return;
      }
      const isPost = input.method === 'POST';
      if (input.method !== 'GET' && !isPost) {
        reject(new HttpTransportError('NETWORK'));
        return;
      }
      if (isPost) {
        if (!Buffer.isBuffer(input.body) || input.body.length < 1
          || input.body.length > MAX_HTTP_REQUEST_BYTES) {
          reject(new HttpTransportError('NETWORK'));
          return;
        }
      } else if (input.body !== undefined) {
        reject(new HttpTransportError('NETWORK'));
        return;
      }
      const address = input.addresses[0];
      if (!address || isIP(address.address) !== address.family) {
        reject(new HttpTransportError('NETWORK'));
        return;
      }
      const secure = input.url.protocol === 'https:';
      if (!secure && input.url.protocol !== 'http:') {
        reject(new HttpTransportError('NETWORK'));
        return;
      }
      const port = input.url.port ? Number(input.url.port) : secure ? 443 : 80;
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        reject(new HttpTransportError('NETWORK'));
        return;
      }

      let settled = false;
      const requestRef: { current?: ClientRequest } = {};
      function cleanup() {
        input.signal?.removeEventListener('abort', onAbort);
      }
      function finish(error?: HttpTransportError, response?: HttpResponse) {
        if (settled) return;
        settled = true;
        cleanup();
        if (error) reject(error);
        else resolve(response as HttpResponse);
      }
      function onAbort() {
        finish(new HttpTransportError('CANCELLED'));
        requestRef.current?.destroy();
      }

      const options = {
        protocol: input.url.protocol,
        hostname: address.address,
        port,
        method: input.method,
        path: `${input.url.pathname}${input.url.search}`,
        headers: {
          ...input.headers,
          Host: input.url.host,
          'Accept-Encoding': 'identity',
          Connection: 'close',
          ...(isPost ? { 'Content-Length': String(input.body?.length ?? 0) } : {}),
        },
        agent: false,
        ...(secure ? { servername: servername(input.url), rejectUnauthorized: true } : {}),
      };

      const onResponse = (response: import('node:http').IncomingMessage) => {
        const chunks: Buffer[] = [];
        let size = 0;
        response.on('data', (chunk: Buffer) => {
          if (settled) return;
          size += chunk.length;
          if (size > input.maxResponseBytes) {
            finish(new HttpTransportError('RESPONSE_TOO_LARGE'));
            response.destroy();
            return;
          }
          chunks.push(Buffer.from(chunk));
        });
        response.on('end', () => {
          finish(undefined, { status: response.statusCode ?? 0, body: Buffer.concat(chunks) });
        });
        response.on('aborted', () => finish(new HttpTransportError('NETWORK')));
        response.on('close', () => {
          if (!response.complete) finish(new HttpTransportError('NETWORK'));
        });
        response.on('error', () => finish(new HttpTransportError('NETWORK')));
      };

      try {
        const request = secure ? httpsRequest(options, onResponse) : httpRequest(options, onResponse);
        requestRef.current = request;
        input.signal?.addEventListener('abort', onAbort, { once: true });
        request.setTimeout(input.timeoutMs, () => {
          finish(new HttpTransportError('TIMEOUT'));
          request.destroy();
        });
        request.on('error', () => finish(new HttpTransportError('NETWORK')));
        request.end(isPost ? input.body : undefined);
      } catch {
        finish(new HttpTransportError('NETWORK'));
        requestRef.current?.destroy();
      }
    });
  }
}