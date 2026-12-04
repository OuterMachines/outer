import { Effect, FileSystem, Option, Path, Schema } from "effect"
import {
  RuntimePackManagedGenerationError,
  verifyRuntimePackManagedTreeDigests,
  type RuntimePackManagedTreeDeclaration,
} from "#outer/runtime-packs/managed-generation"

const fileHashWorkerSource = `
import { closeSync, openSync, readSync } from "node:fs"
const buffer = new Uint8Array(256 * 1024)
self.onmessage = (event) => {
  const { path, maximumBytes } = event.data
  let descriptor = null
  try {
    descriptor = openSync(path, "r")
    const hasher = new Bun.CryptoHasher("sha256")
    let bytes = 0
    for (;;) {
      const read = readSync(descriptor, buffer, 0, buffer.byteLength, null)
      if (read === 0) break
      bytes += read
      if (bytes > maximumBytes) {
        postMessage({ kind: "too_large" })
        return
      }
      hasher.update(buffer.subarray(0, read))
    }
    postMessage({ kind: "hashed", bytes, sha256: hasher.digest("hex") })
  } catch (cause) {
    postMessage({ kind: "failed", message: String(cause) })
  } finally {
    if (descriptor !== null) closeSync(descriptor)
  }
}
`

const FileHashAnswerSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("hashed"),
    bytes: Schema.Number,
    sha256: Schema.String,
  }),
  Schema.Struct({ kind: Schema.Literal("too_large") }),
  Schema.Struct({ kind: Schema.Literal("failed"), message: Schema.String }),
])

const fileHashWorker = Effect.acquireRelease(
  Effect.sync(() => {
    const source = URL.createObjectURL(
      new Blob([fileHashWorkerSource], { type: "application/javascript" }),
    )
    return { source, worker: new Worker(source) }
  }),
  ({ source, worker }) =>
    Effect.sync(() => {
      worker.terminate()
      URL.revokeObjectURL(source)
    }),
).pipe(Effect.map(({ worker }) => worker))

function hashFileOffThread(input: {
  readonly worker: Worker
  readonly path: string
  readonly maximumBytes: number
}) {
  const decodeAnswer = Schema.decodeUnknownEffect(FileHashAnswerSchema)
  return Effect.callback<typeof FileHashAnswerSchema.Type, Schema.SchemaError>(
    (resume) => {
      input.worker.onmessage = (event: MessageEvent) =>
        resume(decodeAnswer(event.data))
      input.worker.onerror = (event: ErrorEvent) =>
        resume(Effect.succeed({ kind: "failed", message: event.message }))
      input.worker.postMessage({
        path: input.path,
        maximumBytes: input.maximumBytes,
      })
    },
  )
}

export function runtimePackManagedTreeSignature(input: {
  readonly root: string
  readonly generation: RuntimePackManagedTreeDeclaration
}) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const entries = yield* Effect.forEach(input.generation.files, (file) =>
      fs.stat(path.join(input.root, file.path)).pipe(
        Effect.map((info) =>
          [
            file.path,
            info.dev,
            Option.getOrElse(info.ino, () => -1),
            String(info.size),
            Option.match(info.mtime, {
              onNone: () => -1,
              onSome: (time) => time.getTime(),
            }),
          ].join(":"),
        ),
      ),
    )
    return entries.join("\n")
  })
}

export function checkRuntimePackManagedDirectorySizes(input: {
  readonly root: string
  readonly generation: RuntimePackManagedTreeDeclaration
}) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    for (const declaration of input.generation.files) {
      const info = yield* fs.stat(path.join(input.root, declaration.path))
      if (info.type !== "File" || Number(info.size) !== declaration.bytes)
        return yield* new RuntimePackManagedGenerationError({
          code: "integrity_failed",
          message: `Managed source file ${JSON.stringify(declaration.path)} does not have its declared size.`,
        })
    }
    return yield* Effect.void
  }).pipe(
    Effect.mapError((cause) =>
      cause instanceof RuntimePackManagedGenerationError
        ? cause
        : new RuntimePackManagedGenerationError({
            code: "integrity_failed",
            message: "Managed generation files could not be checked.",
            cause,
          }),
    ),
  )
}

export function verifyRuntimePackManagedDirectory(input: {
  readonly root: string
  readonly generation: RuntimePackManagedTreeDeclaration
}) {
  return Effect.gen(function* () {
    const path = yield* Path.Path
    const files = yield* Effect.scoped(
      Effect.gen(function* () {
        const worker = yield* fileHashWorker
        return yield* Effect.forEach(input.generation.files, (declaration) =>
          Effect.gen(function* () {
            const answer = yield* hashFileOffThread({
              worker,
              path: path.join(input.root, declaration.path),
              maximumBytes: declaration.bytes,
            })
            if (answer.kind === "too_large")
              return yield* new RuntimePackManagedGenerationError({
                code: "integrity_failed",
                message: `Managed source file ${JSON.stringify(declaration.path)} exceeds its declared size.`,
              })
            if (answer.kind === "failed")
              return yield* new RuntimePackManagedGenerationError({
                code: "integrity_failed",
                message: `Managed source file ${JSON.stringify(declaration.path)} could not be read: ${answer.message}`,
              })
            return {
              path: declaration.path,
              bytes: answer.bytes,
              sha256: `sha256:${answer.sha256}` as const,
            }
          }),
        )
      }),
    )
    yield* verifyRuntimePackManagedTreeDigests({
      generation: input.generation,
      files,
    })
  }).pipe(
    Effect.mapError((cause) =>
      cause instanceof RuntimePackManagedGenerationError
        ? cause
        : new RuntimePackManagedGenerationError({
            code: "integrity_failed",
            message: "Managed generation files could not be verified.",
            cause,
          }),
    ),
  )
}
