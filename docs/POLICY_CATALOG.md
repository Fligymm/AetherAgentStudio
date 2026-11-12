# Trusted Policy Reference Catalog (B1-7)

Date: 2026-11-12. B1-6 was accepted by the user; B1-7 awaits human review.

Follow-up: the user subsequently accepted B1-7 and authorized B1-8.
See [model-only deletion boundaries](SAFE_MODEL_DELETION.md).

## Scope And Version Semantics

`src/electron/main/tools/policy-catalog.ts` defines a code-owned, read-only
catalog. Its single built-in UUID is
`f8c1379a-3b5e-4a64-91bc-6e7215d09a20`, explicitly bound to the literal
`trusted-tools-v2` engine semantics. It is not assigned to existing Agents.

The entry deliberately does not derive its stored engineVersion from the
current engine constant: when POLICY_VERSION changes, this reference stops
resolving and listing until an explicit reviewed compatibility decision.
Changed semantics should receive a new UUID; never silently repoint the old
UUID. No old-engine execution or automatic Agent rewrite is implemented.

`resolvePolicyReference` accepts primitive UUID strings, normalizes case and
returns frozen metadata only when the fixed version equals POLICY_VERSION.
Unknown IDs, invalid values and version mismatches resolve to undefined.
`policyReferenceExists` adapts that lookup to the existing AgentRepository
callback. `listPolicyReferences` returns a frozen array of frozen metadata,
currently at most one entry.

There is no registration/import/update API, user policy editor, dynamic policy
DSL, policy database, migration or network access. Changing source code is a
privileged developer action; this is not a defense against arbitrary Main
code execution. The UUID is a public identifier, not a credential.

## Explicit Main Integration

Trusted Main composition may construct:

```ts
new AgentRepository(manager, policyReferenceExists)
```

This slice tests that composition, including database reopen, but does not
install it in the application's startup path. AgentRepository still defaults
to denying every policy reference. Previously injected test callbacks remain
possible for isolated fixtures; never expose callback injection to Renderer,
imported configuration, prompts or tools.

Recognition permits storing an Agent configuration, not running it. The
catalog has no grant fields and issues no ContextAuthority identity. Tool
Registry, Policy Engine and approvals remain unchanged. Future Runtime must
recheck the saved reference and active engine at execution time; saved data
and history remain readable even if the reference is no longer supported.

Agent history saves only policyId, not a separate engine-version column.
The fixed code mapping makes that ID meaningful for this entry, but there is
no general historical policy engine, signature, policy snapshot or persisted
version pin for arbitrary callback-supplied references. Future custom policies
require their own reviewed identity/version/persistence design.

## Verification

Actual execution for B1-7:

- npm run test:unit: exit 0, 25 files / 600 tests, 7 new.
- npm run typecheck: exit 0.
- npx tsc -p tsconfig.electron.json --noEmit: exit 0.
- npm run lint: exit 0.

Tests cover catalog normalization, invalid/unknown input, no live-object
inspection, frozen metadata, mocked future-engine rejection, explicit Agent
repository integration/reopen, and rejection of catalog metadata as a tool
authorization context. Existing permission/high-risk rejection tests pass.
The engine-version test is a module mock, not a packaged upgrade test.
Database integration uses new external temporary fixtures and retains them.

No production build, full Node isolation, real Electron startup/Smoke, user
database migration, remote push or PR was performed. No migration was added;
the previously registered v5 startup behavior remains. C1 remains FAIL and
B3 remains closed.

Next: human review, then scope a safe deletion contract (history/reference and
credential retention, no automatic key deletion) before implementing deletion;
production composition and IPC/UI still need separately reviewed boundaries.
