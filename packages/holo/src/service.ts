import { openBranch } from "#holo/core/branches"
import { checkoutBranch } from "#holo/core/checkout"
import { type Core, type HoloFailure, versionOf } from "#holo/core/core"
import { buildPrewarm } from "#holo/core/prewarm"
import { refreshHead } from "#holo/core/repositories"
import { sealBranch } from "#holo/core/sealing"
import { saveBranch, versionsOf } from "#holo/core/versions"
import { VERSION } from "#holo/name"
import { repositoryAtDir, resolveSession } from "#holo/session"
import { runFiles } from "#holo/tool"
import { decodeFilesInput, versionNumber } from "#holo/tool-schema"
import { fewNames, savedText } from "#holo/tool-text"
import { Effect, type FileSystem, type Path, Schema } from "effect"

const SessionSchema = Schema.Struct({
  dir: Schema.String,
  branchId: Schema.NullOr(Schema.String),
  branchName: Schema.NullOr(Schema.String),
  autoCreate: Schema.Boolean,
})

const FilesCallSchema = Schema.Struct({
  session: SessionSchema,
  input: Schema.Json,
})
const DirSchema = Schema.Struct({ dir: Schema.String })
const OpenSchema = Schema.Struct({
  dir: Schema.String,
  name: Schema.String,
  from: Schema.NullOr(Schema.String),
  version: Schema.NullOr(Schema.String),
  line: Schema.NullOr(Schema.String),
})
const SaveSchema = Schema.Struct({
  session: SessionSchema,
  note: Schema.NullOr(Schema.String),
  turn: Schema.Boolean,
})
const PrewarmSchema = Schema.Struct({
  dir: Schema.String,
  force: Schema.Boolean,
})

type FailureText = { readonly code: string; readonly message: string }

type CallAnswer =
  | { readonly ok: true; readonly result: Schema.Json }
  | { readonly ok: false; readonly error: FailureText }

const failureText = (
  failure: HoloFailure | Schema.SchemaError,
): FailureText => {
  switch (failure._tag) {
    case "HoloRefused":
      return { code: failure.code, message: failure.message }
    case "AdapterRefused":
      return { code: "refused", message: failure.message }
    case "CommandFailed":
      return {
        code: "command_failed",
        message: `${failure.message}${failure.stderr.trim() === "" ? "" : `: ${failure.stderr.trim().split("\n").slice(-4).join(" ")}`}`,
      }
    case "ReaderFailed":
      return { code: "reader_failed", message: failure.message }
    case "StoreError":
      return { code: "store", message: failure.message }
    case "SchemaError":
      return {
        code: "input",
        message: `The call is not in a shape holo reads: ${failure.message}`,
      }
    default:
      return { code: "failed", message: failure.message }
  }
}

const branchesOf = (core: Core, dir: string) =>
  Effect.gen(function* () {
    const repository = yield* repositoryAtDir(core, dir)
    const head = yield* refreshHead(core, repository)
    const rows = []
    for (const branch of yield* core.store.branchList(repository.id)) {
      if (branch.state !== "open") continue
      const state = yield* sealBranch(core, branch)
      const base = yield* versionOf(core, branch.base)
      const versions = yield* versionsOf(core, branch)
      rows.push({
        id: branch.id,
        name: branch.name,
        changed: state.changes.length,
        checkout: branch.checkout?.dir ?? null,
        versions: versions.length,
        base: base.commit.slice(0, 12),
        current: base.folder === head.folder,
        start: branch.start,
      })
    }
    return {
      repository: {
        path: repository.path,
        kind: repository.kind,
        line: repository.line,
        head: head.commit,
      },
      branches: rows,
    }
  })

const openRun = (core: Core, input: typeof OpenSchema.Type) =>
  Effect.gen(function* () {
    const repository = yield* repositoryAtDir(core, input.dir)
    return yield* core.locked(
      repository.id,
      Effect.gen(function* () {
        const known = yield* core.store.branchNamed(repository.id, input.name)
        const branch =
          known ??
          (yield* openBranch(core, repository, {
            name: input.name,
            start:
              input.from !== null
                ? {
                    kind: "branch",
                    branch: input.from,
                    saved: versionNumber(input.version ?? undefined),
                  }
                : input.line !== null
                  ? { kind: "line", name: input.line }
                  : { kind: "head" },
          }))
        const done = yield* checkoutBranch(core, branch, {
          folders: "all",
          leftOut: [],
        })
        return {
          branchId: branch.id,
          name: branch.name,
          made: known === undefined,
          repository: repository.path,
          dir: done.checkout.dir,
          warmed: done.warmed,
        }
      }),
    )
  })

const saveTurn = (core: Core, input: typeof SaveSchema.Type) =>
  Effect.gen(function* () {
    const resolved = yield* resolveSession(core, input.session)
    if (resolved.branch === null) return "There is no branch here to save."
    return savedText(
      yield* saveBranch(core, resolved.branch, {
        reason: input.turn ? "turn" : "saved",
        note: input.note ?? undefined,
        onlyIfChanged: input.turn,
      }),
    )
  })

const prewarm = (core: Core, input: typeof PrewarmSchema.Type) =>
  Effect.gen(function* () {
    const repository = yield* repositoryAtDir(core, input.dir)
    const done = yield* buildPrewarm(core, repository, { force: input.force })
    return done.built
      ? `Prewarmed ${repository.path} at ${done.base.commit.slice(0, 12)} in ${done.seconds.toFixed(1)} s: new checkouts start with ${done.base.outputs.length === 0 ? "nothing extra" : fewNames(done.base.outputs)}.`
      : `${repository.path} is already prewarmed at ${done.base.commit.slice(0, 12)}.`
  })

const decoded = <S extends Schema.Codec<unknown, unknown>>(
  schema: S,
  value: unknown,
) => Schema.decodeUnknownEffect(schema)(value)

export const callService = (core: Core, method: string, input: Schema.Json) => {
  const run = (): Effect.Effect<
    Schema.Json,
    HoloFailure | Schema.SchemaError,
    FileSystem.FileSystem | Path.Path
  > => {
    switch (method) {
      case "status":
        return Effect.succeed({
          version: VERSION,
          pid: process.pid,
          root: core.places.root,
        })
      case "files":
        return decoded(FilesCallSchema, input).pipe(
          Effect.flatMap((call) =>
            decodeFilesInput(call.input).pipe(
              Effect.flatMap((args) => runFiles(core, call.session, args)),
            ),
          ),
        )
      case "ls":
        return decoded(DirSchema, input).pipe(
          Effect.flatMap((call) => branchesOf(core, call.dir)),
        )
      case "open":
        return decoded(OpenSchema, input).pipe(
          Effect.flatMap((call) => openRun(core, call)),
        )
      case "save":
        return decoded(SaveSchema, input).pipe(
          Effect.flatMap((call) => saveTurn(core, call)),
        )
      case "prewarm":
        return decoded(PrewarmSchema, input).pipe(
          Effect.flatMap((call) => prewarm(core, call)),
        )
      default:
        return Effect.succeed({ unknownMethod: method })
    }
  }
  return run().pipe(
    Effect.map((result): CallAnswer => ({ ok: true, result })),
    Effect.catch((failure) =>
      Effect.succeed<CallAnswer>({ ok: false, error: failureText(failure) }),
    ),
  )
}
