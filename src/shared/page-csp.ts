export function pageCsp(developmentNonce?: string): string {
  const nonce = developmentNonce ? ` 'nonce-${developmentNonce}'` : '';
  return [
    "default-src 'none'",
    `script-src 'self'${nonce}`,
    `style-src 'self'${nonce}`,
    "img-src 'self'",
    "font-src 'self'",
    developmentNonce ? "connect-src 'self' ws://127.0.0.1:5173" : "connect-src 'none'",
    "frame-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "worker-src 'none'",
  ].join('; ');
}
