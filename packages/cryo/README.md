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

## Static TypeScript modules

Use `Cryo.runModule` for a finite set of files with a default handler. The
caller supplies the source text. Relative imports need a literal `./` path
and an extension. Host modules explicitly bind named exports to tools on
this run's host.

```ts
import { Cryo, Host } from "@outermachines/cryo"

const host = {
  double: Host.fn<number, number>({
    description: "Double the supplied number",
    call: (number) => 2 * number,
  }),
}
const hostModules = {
  "@example/math": { version: "1", exports: { twice: "double" } },
}
const paused = await Cryo.runModule(
  {
    entry: "main.ts",
    files: {
      "main.ts": `
        import { next } from "./helper.ts"
        import { twice } from "@example/math"
        export default async function main(input: number) {
          const item = next(input)
          await pause({ item })
          return twice(item)
        }
      `,
      "helper.ts": "export const next = (n: number) => n + 1",
    },
  },
  { host, hostModules, input: 3, timeoutMs: 2000 },
)
if (paused.status === "paused") {
  const result = await Cryo.resume(paused.snapshot, {
    host,
    hostModules,
    pauseAnswer: true,
    timeoutMs: 2000,
  })
  console.log(result)
}
```

QuickJS links the entire supplied graph before any module runs. File access,
package lookup, dynamic imports, cycles and dynamic code evaluation are
unavailable. The limits are 16 files, eight relative import levels, 256 KiB
of source and 256 KiB of input. A module name is shorter than 256 UTF-8 bytes.
A host export supplies a callable tool. It never transfers the underlying
implementation or grants access to a filesystem or network.

### Restoring a paused module

Keep snapshots private and accept them only from a trusted store. A snapshot
retains the compiled graph, input, live bindings and pending calls. Its header
records compiler, source, graph and host fingerprints. Editing a helper changes
the next fresh run. Resume with the original host export names and versions.
Change an export version whenever its contract changes. Each host operation
must check current authorization, even when a previous operation was allowed.

Use a separate durable journal per execution for actions with effects. Keep the
same journal through every resume. A settled call reuses its recorded outcome.
An unresolved intent needs reconciliation with the provider before another
attempt. Check the original receipt before acting again.

Compact snapshots use the `zstd-delta-v2` codec. A separate, deterministic
reference image makes the delta portable between processes. The live guest
keeps its own clock and randomness. Cryo verifies the reconstructed memory
digest before guest code or pending actions can resume. Full `zstd` or `gzip`
snapshots still restore on the matching engine. Older deltas lack a verifiable
reference image. Keep their bytes and journal for review. Recover from a
matching full checkpoint or reconstruct from a complete, verified record
of the original execution. Reconcile any uncertain effects first.

This build retains the previous engine with SHA-256
`30d5cb35dcfa8ff006957177fb6da49f33c2ef9b15634195b29b11f71f00dc9c`.
A paused script selects its exact engine by digest, including when forming
another delta snapshot. An unknown digest or incompatible host export stops
restore before dispatch. Keep the original snapshot and journal, restore a
compatible build, and review any unsettled actions. Retire a retained engine
only after every supported deployment has drained or explicitly retired its
snapshots and backups and reconciled their pending effects.

## Build & verify

```sh
bun run build:wasm   # Rebuilds assets/cryo.wasm via zig cc -target wasm32-wasi
bun run test         # Runs end-to-end Vitest scenarios
```
