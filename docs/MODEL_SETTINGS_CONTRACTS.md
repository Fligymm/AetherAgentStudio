# Model And Settings Contracts

Status: B1-2 implemented for human review; no persistence, IPC or network.

## Model Configuration

The taskbook section 4.2 fields are retained. A positive 32-bit `version` is
added for future optimistic updates. UUID/UTC timestamp rules are shared with
Agent contracts through `configuration-fields.ts`; Agent behavior is unchanged.

- Drafts contain name, provider type, base URL, model name and capabilities.
- Storage records add Main-owned ID/version/timestamps and an optional opaque
  `credential:<lowercase-UUID>` reference. This is a proposed reference format;
  the secure store and reference ownership checks are not implemented.
- Update requests require ID, expectedVersion (1-2147483646), and full draft.
  They cannot set a credential reference. A future separate Main-only credential
  service must authenticate and bind references; reference syntax is not authority.
- Public records/projected results exclude credentialRef entirely. B2-6 adds only
  the read-only boolean `credentialBound`; no API key, password, headers, approval
  or permission fields are allowed.
- Name: trimmed, 1-100 UTF-16 code units. Model name: 1-200, no surrounding
  whitespace or control characters. Model identifier content is otherwise
  preserved. Base URL: 1-2048 characters. Capabilities are explicit booleans
  describing configuration, not independently verified provider capabilities.

## Endpoint Admission

This deliberately conservative initial policy accepts:

- OpenAI-compatible: HTTPS, multi-label ASCII DNS names, optional port,
  optional path of alphanumeric/underscore/hyphen segments.
- Ollama: HTTP/HTTPS to literal localhost, 127.0.0.1, or [::1], optional valid
  positive port, root path only.

Credentials/userinfo, query strings (including empty delimiters), fragments,
percent encodings, backslashes, whitespace/non-ASCII, dot segments and cloud
IP literals are rejected. Common local/reserved suffixes are refused.
Alternative loopback encodings are refused instead of normalized into trust.

This is lexical admission only, not complete SSRF protection. DNS is not
resolved, local routes are not inspected, and hostnames may still resolve to
private addresses. Before ANY request, Main must validate every DNS result and
connected destination, control redirects/proxies, enforce timeout/cancellation,
and obtain appropriate destination/data authorization. localhost resolution
and HTTPS certificates also require actual connection-time verification.
No connection code exists here; passing these schemas never authorizes a
connection or enables automatic local/cloud switching.

LAN Ollama, IP-based cloud endpoints, Unicode domains and more complex paths
are intentionally unsupported pending explicit policy review.
URLs/model names/free text are not automatically secret-free: these contracts
are not a secret scanner, and raw values must not be logged indiscriminately.

## Settings

Only existing interface preferences are modeled: navigationDensity
(`comfortable`/`compact`), reduceMotion (boolean), appearance (`dark`).
Defaults are returned as new objects. Stored settings add version and updatedAt;
updates require an expectedVersion and a complete draft.

No generic key/value settings, filesystem paths, network grants, approval
overrides, secret values or system policy toggles are supported. The existing
UI remains session-only. reduceMotion=false must never override the operating
system's reduced-motion preference when UI persistence is connected.

## Boundary And Next Step

Schemas describe already-serialized JSON data, not hostile live objects.
Future import/IPC paths require bounded preflight, fixed public error envelopes,
trusted sender validation and response projection. `projectModelConfig` is an
internal function: callers must not return raw Zod exceptions to Renderer.

After contract review, implement incremental migrations, Main-only
Repository/Service CRUD, atomic Agent history and optimistic updates.
Model/policy existence and deletion rules remain unresolved dependencies;
do not create dummy policy records or bypass Registry/Policy to unblock them.
Credential lifecycle belongs to B2; real model requests remain gated.
No schema guarantees concurrent writes, persistence or historical integrity.
