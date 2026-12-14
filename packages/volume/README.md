# Volume

Volume stores immutable file revisions, publishes them conditionally, and lets another computer take over writing after it has verified a replica. It uses Effect and the Node filesystem APIs. A single process can open a local Volume without running a server.

## Save and read a file

Use a private directory for Volume data. Paths in the catalog are relative names such as `clips/a.mov`. The application chooses a stable commit ID for each intended write. Keep that ID with the request so you can look up the outcome if the reply is lost.

```ts
import { resolve } from "node:path"
import { Effect, Stream } from "effect"
import { digest, openVolume } from "@outermachines/volume"

const volume = await Effect.runPromise(
  openVolume({ root: resolve("example-volume") }),
)
const save = Effect.gen(function* () {
  const path = "notes/greeting.txt"
  const commitId = digest("example/first-greeting")
  const { head } = yield* volume.describe
  const revision = yield* volume.write(
    { path, commitId, generation: head.generation, expected: null },
    Stream.make(new TextEncoder().encode("Hello, world!")),
  )

  const chunks = yield* Stream.runCollect(
    volume.read(revision.commitId, { offset: 7, length: 5 }),
  )
  return new TextDecoder().decode(Buffer.concat(chunks))
})

console.log(await Effect.runPromise(save)) // world
```

`expected: null` requires a new path. To replace a file, pass the commit ID returned by `volume.resolve(path)` as `expected` and use a fresh commit ID for the edit. A conflicting commit leaves the current file in place and retains the candidate as a conflict. On an interrupted request, check `volume.lookup(commitId)` before retrying. Keep the same ID, path, contents, expected revision and generation for a retry. Resolve a conflict explicitly before submitting another edit.

## Work with large data

Feed `write` a stream of bounded byte arrays. Consume `read` with `Stream.runForEach` to keep memory bounded. The example collects only five bytes. Reads use a specific published revision, so further edits cannot change which bytes belong to that range.

- Use `list(directory, start, limit)` for the first page. Each page includes `entries`, `total` and `version`. Pass the version as the fourth argument when continuing. If the catalog changes, restart the listing.
- Use `wireByteCount(bigint)` for byte counts and offsets. It emits a number when exact and a canonical decimal string for larger values. Convert back with `byteCount(value)` before doing arithmetic.
- For a resumable upload, call `start(target, manifest)`, inspect `progress(commitId, from)` and supply missing pieces with `put`. Follow `nextIndex` until the scan ends. Large manifests require a proof for each piece. `accept` verifies custody and `commit` publishes. `cancel` stops a pending upload.
- The optional `quota` bounds individual captures and the total size of published files. Plan additional disk space for retained history, pending transfers and replicas.

When supplying your own transport, `transferChunks` requests one missing range at a time by default. Set `concurrency` from 1 to 4 if your transport can serve independent ranges concurrently. The receiver keeps at most one window in flight. It verifies and writes each piece in order. Use `checkCapacity` to check free space before each write. Keep `verify` safe to run concurrently when opting into parallel fetches. Retry with the same entry and manifest after an interruption.

## Replication and writer changes

Each participant has a unique `computerId` and a private storage root. They must agree on one `Authority` for the catalog and current writer. `openAuthority` provides a filesystem-backed authority. For independent hosts, provide a shared authority with immutable pages and atomic conditional saves against the current version. A separate authority on each computer cannot coordinate writer changes.

1. The current writer calls `replicate(operationId, destination, generation)`.
2. The destination calls `advance(operationId, source, budget)` until the copy is complete. Reopen with the same identity, authority and data root after an interruption. Continue with the same operation ID.
3. To move writing, the destination calls `promote(operationId, source)`. It verifies the copy, asks the previous writer to stop accepting changes and conditionally advances the writer generation. Check the shared head after any uncertain reply. A copy made stale by a new publication must be refreshed.

`volume.source` exposes the operations a peer needs for a transfer. Applications supply authenticated transport and establish the caller's identity. The optional `authorize` callback checks access to inspection, reads, staging, publication, copying and handover. Without it the local API trusts its caller. Apply access checks before exposing data or forwarding a peer request.

## Build from source

From the standalone package directory, run `bun install` and `bun run build`. The library exports its JavaScript and TypeScript declarations from `dist`. To try it in another project, run `bun pm pack` and install the resulting tarball there.
