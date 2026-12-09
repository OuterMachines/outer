# `@outer/invocation-runtime`

Container-side runtime for executing Outer work invocations inside isolated workspaces.

This package is usually consumed by the gateway runtime rather than used as a standalone library.

## What it does

- reads framed JSON input from `stdin`
- validates the exact host-issued Invocation Attempt envelope and resource grant
- bootstraps the materialized Space/service runtime context
- runs a bounded consumer loop under host deadline, cancellation, authority,
  and resource ceilings
- emits streaming Attempt evidence plus final framed output on `stdout`; the
  host remains the only Invocation/Task settlement authority
- bundles tool helpers for permissions, tasks, MCP proxying, web access, and document extraction

## Workspace commands

| Command | Purpose |
| --- | --- |
| `bun run --filter=@outer/invocation-runtime build` | Compile the package to `dist/`. |
| `bun run --filter=@outer/invocation-runtime test` | Run package tests. |
| `bun run --filter=@outer/invocation-runtime typecheck` | Run TypeScript checks. |

## Key files

- `src/index.ts` - container entrypoint and stream framing
- `src/host/` - Attempt bootstrap, runtime creation, prompt shaping, and tool runtime wiring
- `src/tools/` - built-in container tools such as permissions, MCP proxying, tasks, and web/document helpers
- `src/services/` - service runtime bridge used inside the container

## Related packages

- [`@outer/processor`](../processor/README.md) provides the runtime type surface and turn-processing helpers consumed by the invocation runtime.
- [`@outer/authoring`](../authoring/README.md) provides the service runtime types consumed by the invocation runtime.
- [`packages/gate`](../gate) defines the public root Task/Task/Invocation envelope
  consumed by host services.
- [`@outer/invocation-runtime-protocol`](../invocation-runtime-protocol) defines
  the framed runner wire protocol and exact protocol version.

The runtime does not create Tasks, interpret provider disposition as product
state, or provide compatibility readers/fallbacks for old execution shapes.
Each start must carry required root Task/Task/Obligation/Invocation/Attempt identity;
missing, legacy, future, and mismatched versions are refused before execution.
