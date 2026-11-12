# Agent Business Contracts

B1-5 follow-up: Main-only definition/history persistence is now implemented,
awaiting human review. See [persistence boundaries](AGENT_PERSISTENCE.md).
The no-database statements below describe the original B1-1 slice only.

Status: B1-1 implementation for human review, not Phase 2 completion.
Source: taskbook section 4.1 and development plan B1.

## Scope

`src/shared/agent-definition.ts` contains browser-compatible Zod contracts and
a bounded JSON draft parser. It has no Node, Electron, database, network,
credential-store, tool-registry, or policy-engine access.

- `AgentDraft`: the taskbook's editable fields; no ID, version, or timestamps.
- `AgentDefinition`: a draft plus Main-owned ID, version, and UTC timestamps.
- `AgentUpdateRequest`: ID, explicit `expectedVersion`, and a complete draft.
- `AgentVersion`: an Agent ID/version bound to a complete definition snapshot.

There is no database migration, persistence implementation, IPC, creation UI,
model request, or runnable Agent in this slice. ModelConfig and settings
contracts are now implemented in the separate [B1-2 slice](MODEL_SETTINGS_CONTRACTS.md),
pending human review; persistence remains a follow-up.

## Validation Decisions

- Agent, model-config, and policy references are UUIDs, normalized to lowercase.
  Validation does not prove that a referenced record exists.
- Name is trimmed and limited to 100 UTF-16 code units. Description is at most
  1000. Prompt is nonblank and at most 16384; prompt whitespace is preserved.
- Up to 32 unique tool IDs use the existing registry's lexical format and
  100-character limit. They are requests, not registration or permission.
- Iterations: 1-100; timeout: 1-3600000 ms; tool calls: 0-100, all integers.
  These are proposed contract ceilings, not proof of Runtime enforcement.
- Memory mode is `none` or `session`. Unknown fields are rejected at each level.
- Version is a positive 32-bit integer. Updates require an expected version
  below the maximum, leaving room to increment without overflow.
- Timestamps are valid UTC calendar instants in exact millisecond ISO format.
  `updatedAt` cannot precede `createdAt`.
- History snapshots must match their envelope's Agent ID and version. This
  check is not a signature, tamper-proof archive, or database uniqueness rule.

## Import Boundary

`parseAgentDraftJson` accepts only primitive JSON strings, bounded to 65536
UTF-8 bytes before JSON parsing; a character-count check precedes encoding.
Invalid inputs return the existing fixed `VALIDATION_ERROR` envelope. No
original JSON, Zod issues, prompt, exception, or credential is returned/logged.

Importing persisted metadata is rejected. Live objects, getters, serialization
hooks, and cyclic inputs are rejected without inspection. Schema exports are
for JSON data contracts; a future live-object IPC boundary still needs its own
bounded descriptor-safe preflight and sender authorization.

No API-key or credential fields are supported. Free text is not automatically
secret-free or safe to send to a model; this parser is not a secret scanner.
Prompt content cannot grant authority. `policyId` cannot modify system policy.

## Repository Follow-Up

After human confirmation of this contract:

1. Specify ModelConfig/settings contracts and credential-reference ownership.
2. Add an incremental migration without changing existing migration checksums.
3. Implement Main-only Repository/Service CRUD with injected ID/clock sources.
4. Atomically persist definition and history; enforce unique `(agentId, version)`
   and optimistic concurrency with `expectedVersion`; reject stale updates.
5. Validate model/policy reference existence and safe deletion semantics.
6. Only then add allowlisted IPC, preload methods, and UI flows with tests.

The request schema itself does not implement concurrency, generate metadata,
preserve history, authorize operations, or guarantee persistence. Real restart
and Electron validation remain separately gated; C1/B3 are unchanged.
