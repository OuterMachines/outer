# `@outermachines/cryo`

Confined, resumable QuickJS-NG WebAssembly sandbox for coding agents: freeze live JavaScript/TypeScript execution to a compact byte snapshot at any `await` boundary and resume it in another process or on another machine.

## Why Cryo

- **Real ES2023+ JS + TypeScript stripping:** Runs `quickjs-ng` (`v0.18.0`) compiled to standalone `wasm32` (`assets/cryo.wasm`, ~715 KiB)—full `Proxy`, `Reflect`, `#private`, `TypedArray`, `Map`/`Set`, `RegExp`, `Promise.all`, and `try/finally` in `async` functions.
- **Compact `toBytes()` snapshots:** At any `await` boundary, QuickJS's C stack is empty and 100% of VM state lives in WASM linear memory. Cryo runs GC, XOR-deltas against a pre-warmed baseline, and compresses with `zstd` (~8–20 KiB typical snapshots, ~0.65 ms warm boot, ~3.5 ms WASM restore).
- **Hard isolation:** Imported `WebAssembly.Memory` with a strict `maximum` page ceiling, dedicated Worker-thread execution, zero ambient WASI filesystem/network/env access, and an active-CPU clock that pauses while awaiting slow host tools.
- **Crash-safe agent durability:** Pre-call `intend` / post-call `settle` journaling (`Host.durableFn`) prevents non-idempotent side effects from firing twice after a crash before snapshot persistence.
- **Ergonomic Code Mode primitives:** `tools.*`, BM25 `searchTools` / `describeTool` / `describeNamespace` / `ALL_TOOLS`, transactional `store` / `load` (survives snapshots, rolls back on error), out-of-VM `values.put` / `values.get` handles, explicit `pause()`, two-tier private fault isolation, and an Effect adapter (`@outermachines/cryo/effect`).

## Quick example

```ts
import { Cryo, Host, createFileJournal } from "@outermachines/cryo"

const host = {
  sendEmail: Host.durableFn<{ to: string; body: string }, { id: string }>({
    description: "Send an email",
    call: async ({ to, body }) => ({ id: `sent:${to}:${body.length}` }),
  }),
}

const journal = createFileJournal("/tmp/cryo-journal.json")

const paused = await Cryo.run(
  `
    const sent = await tools.sendEmail({ to: "alex@example.com", body: "hi" });
    const note = await pause({ sentId: sent.id, ask: "Add a follow-up note" });
    return { sentId: sent.id, note };
  `,
  { host, journal, maxMemoryBytes: 16 * 1024 * 1024, timeoutMs: 2_000 },
)

if (paused.status === "paused") {
  // Save paused.snapshot (Uint8Array) to disk or send to another machine...
  const done = await Cryo.resume(paused.snapshot, {
    host,
    journal,
    pauseAnswer: "Looks good!",
  })
  console.log(done)
}
```

## Build & verify

```sh
bun run build:wasm   # Rebuilds dist/cryo.wasm via zig cc -target wasm32-wasi
bun run test         # Runs end-to-end Vitest scenarios
```
