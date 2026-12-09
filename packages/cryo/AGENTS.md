# AGENTS.md

Guidance for coding agents working on `@outermachines/cryo`, the `cryo`
command and resumable QuickJS-NG WebAssembly sandbox library.

## What it is

One package that is both a command and a library:

- `csrc/cryo_wasm.c` + `vendor/quickjs-ng` compile via `zig cc -target wasm32-wasi`
  into `assets/cryo.wasm`, a confined QuickJS-NG v0.18.0 reactor with zero ambient
  WASI access and an integer-indexed async host-call bridge.
- `src/wasm-engine.ts` owns the low-level WASM VM, pre-warmed baseline linear
  memory, XOR-delta + zstd `toBytes()` / `fromBytes()` snapshots, and snapshot
  header inspection.
- `src/worker-entry.ts` and `src/worker-client.ts` isolate execution inside a
  Worker thread with a SharedArrayBuffer interrupt flag and an active-CPU clock
  that pauses while awaiting host calls.
- `src/host.ts` defines `Host.fn`, `Host.durableFn`, `Host.namespace`,
  `CryoPublicError`, pre-call `intend`/`settle`
  durability journals, out-of-VM value handle storage, and private fault records.
- `src/cryo.ts` and `src/effect.ts` expose the Promise (`Cryo.run`,
  `Cryo.resume`) and Effect (`runEffect`, `resumeEffect`) APIs.
- `src/cli.ts` is the `cryo` command (`run`, `resume`, `inspect`).

The npm name lives only in `package.json`; the command's name only in
`src/name.ts`.

## Rules

- It stands alone: no `@outer/*` imports and no relative imports. An oxlint
  override for `packages/cryo/**` refuses both, and runs with lint.
- Use `#cryo/*` subpath imports for internal modules.
- Rebuilding `dist/cryo.wasm` uses `bun run build:wasm` (requires `zig`).
- Outer's `@outer/tool-program-runtime` imports `@outermachines/cryo` from the
  workspace; run both `packages/cryo` scenarios and Outer's Code Mode checks
  when changing the engine or snapshot format.

## Checking a change

```bash
bun run --cwd packages/cryo test
```

Set `CRYO_COMMAND` to a compiled binary to run CLI scenarios against it.
