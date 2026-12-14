import {
  Action,
  Resource,
  type ResourceObserverPublisher,
} from "@outer/constellation"
import {
  VolumeInputSchema,
  VolumeMoveCommandSchema,
  type VolumeInput,
  type VolumeMoveCommand,
  type VolumeResult,
} from "@outer/gate/contracts/volume"
import { Effect, Option, Queue, Schema, type Scope } from "effect"
import * as Hex from "effect/encoding/Hex"
import {
  CreationFailureSchema,
  OuterClientCreation,
  creationFailure,
  type CreationFailure,
} from "#creation-data"
import { foldersChangedFacts } from "#internal/folder-facts"

const RETRY_LIMIT = 5
const RETRY_SPACING = "3 seconds"

const VolumeMoveSchema = Schema.Struct({
  operationId: Schema.String,
  source: Schema.String,
  destination: Schema.String,
  state: Schema.Literals(["copying", "ready", "switching"]),
})
export type VolumeMove = typeof VolumeMoveSchema.Type

const VolumePlacementSchema = Schema.Struct({
  writer: Schema.String,
  generation: Schema.Int,
  acceptsMoves: Schema.Boolean,
  moves: Schema.Array(VolumeMoveSchema),
})
type VolumePlacement = typeof VolumePlacementSchema.Type

const VolumeMoveProgressSchema = Schema.Struct({
  operationId: Schema.NullOr(Schema.String),
  destination: Schema.String,
  phase: Schema.Literals(["copying", "switching"]),
  copiedBytes: Schema.Number,
  reconnecting: Schema.Boolean,
})
export type VolumeMoveProgress = typeof VolumeMoveProgressSchema.Type

const running = new Map<string, VolumeMoveProgress>()
const watchers = new Set<() => void>()
const placementWatchers = new Set<() => void>()
const pauses = new Map<string, () => void>()

const report = (folderId: string, progress: VolumeMoveProgress | undefined) =>
  Effect.sync(() => {
    if (progress === undefined) running.delete(folderId)
    else running.set(folderId, progress)
    for (const watcher of watchers) watcher()
  })

const placementChanged = Effect.sync(() => {
  for (const watcher of placementWatchers) watcher()
})

const watching = (watched: Set<() => void>) =>
  Effect.gen(function* () {
    const changes = yield* Queue.sliding<void>(1)
    const watcher = () => {
      Queue.offerUnsafe(changes, undefined)
    }
    watched.add(watcher)
    yield* Effect.addFinalizer(() => Effect.sync(() => watched.delete(watcher)))
    return changes
  })

export const pauseVolumeMove = (folderId: string) => {
  const pause = pauses.get(folderId)
  pauses.delete(folderId)
  pause?.()
}

type Details = Extract<VolumeResult, { readonly family: "volume" }>
type Replication = Extract<VolumeResult, { readonly kind: "replication" }>

const unexpected = creationFailure("The Volume returned an invalid response.")
const decodeInput = Schema.decodeUnknownEffect(VolumeInputSchema)
const decodeCommand = Schema.decodeUnknownEffect(VolumeMoveCommandSchema)

const ask = (folderId: string, input: VolumeInput) =>
  Effect.gen(function* () {
    const { volume } = yield* OuterClientCreation
    if (volume === undefined)
      return yield* Effect.fail(
        creationFailure("Volumes are unavailable on this computer."),
      )
    return yield* volume({ folderId, input })
  })

const placementOf = (details: Details): VolumePlacement => ({
  writer: details.writer,
  generation: details.generation,
  acceptsMoves: details.acceptsMoves === true,
  moves: details.moves.flatMap(
    ({ operationId, source, destination, state, generation }) =>
      generation !== details.generation ||
      state === "confirmed" ||
      state === "canceled"
        ? []
        : [{ operationId, source, destination, state }],
  ),
})

const placement = (folderId: string) =>
  Effect.gen(function* () {
    const result = yield* ask(folderId, { protocol: 1, action: "describe" })
    if ("_tag" in result)
      return yield* Effect.fail(creationFailure(result.message))
    if (!("family" in result)) return yield* Effect.fail(unexpected)
    return placementOf(result)
  })

const observed = <A, I>(
  schema: Schema.Codec<A, I>,
  read: Effect.Effect<A, CreationFailure, OuterClientCreation>,
  changed: Effect.Effect<void>,
  publish: ResourceObserverPublisher<I>,
) =>
  Effect.gen(function* () {
    const encode = Schema.encodeSync(schema)
    const same = Schema.toEquivalence(schema)
    let shown = yield* read
    yield* publish.initial(encode(shown))
    yield* publish.drain
    return yield* Effect.forever(
      Effect.gen(function* () {
        yield* changed
        const next = yield* Effect.option(read)
        if (Option.isNone(next) || same(shown, next.value)) return
        shown = next.value
        yield* publish.live(encode(shown))
      }),
    )
  })

const VolumeInputKeySchema = Schema.Struct({ folderId: Schema.String })

export const VolumePlacementResource = Resource.define({
  id: "outer.volume.placement",
  input: VolumeInputKeySchema,
  value: VolumePlacementSchema,
  failure: CreationFailureSchema,
  requires: [OuterClientCreation] as const,
  key: {
    codec: Schema.String,
    select: (input: typeof VolumeInputKeySchema.Type) => input.folderId,
  },
  mode: "observer",
  refreshOn: "none",
  acquire: (input: {
    readonly input: typeof VolumeInputKeySchema.Type
    readonly key: string
    readonly publish: ResourceObserverPublisher<
      typeof VolumePlacementSchema.Encoded
    >
  }): Effect.Effect<void, CreationFailure, OuterClientCreation | Scope.Scope> =>
    Effect.gen(function* () {
      const { preparationChanges } = yield* OuterClientCreation
      const changed =
        preparationChanges === undefined
          ? Effect.sleep(RETRY_SPACING)
          : yield* preparationChanges
      const changes = yield* watching(placementWatchers)
      yield* Effect.forkScoped(
        changed.pipe(
          Effect.andThen(Queue.offer(changes, undefined)),
          Effect.forever,
        ),
      )
      return yield* observed(
        VolumePlacementSchema,
        placement(input.key),
        Queue.take(changes),
        input.publish,
      )
    }),
})

const ShownProgressSchema = Schema.NullOr(VolumeMoveProgressSchema)

export const VolumeMoveProgressResource = Resource.define({
  id: "outer.volume.move-progress",
  input: VolumeInputKeySchema,
  value: ShownProgressSchema,
  failure: CreationFailureSchema,
  requires: [] as const,
  key: {
    codec: Schema.String,
    select: (input: typeof VolumeInputKeySchema.Type) => input.folderId,
  },
  mode: "observer",
  refreshOn: "none",
  acquire: (input: {
    readonly input: typeof VolumeInputKeySchema.Type
    readonly key: string
    readonly publish: ResourceObserverPublisher<
      typeof ShownProgressSchema.Encoded
    >
  }): Effect.Effect<void, CreationFailure, Scope.Scope> =>
    Effect.gen(function* () {
      const changes = yield* watching(watchers)
      yield* input.publish.initial(running.get(input.key) ?? null)
      yield* input.publish.drain
      return yield* Queue.take(changes).pipe(
        Effect.andThen(
          Effect.suspend(() =>
            input.publish.live(running.get(input.key) ?? null),
          ),
        ),
        Effect.forever,
      )
    }),
})

const VolumeMoveInputSchema = Schema.Union([
  Schema.Struct({
    folderId: Schema.String,
    step: Schema.Literal("start"),
    destination: Schema.String,
    changeHost: Schema.Boolean,
  }),
  Schema.Struct({
    folderId: Schema.String,
    step: Schema.Literal("continue"),
    operationId: Schema.String,
    destination: Schema.String,
    changeHost: Schema.Boolean,
  }),
  Schema.Struct({
    folderId: Schema.String,
    step: Schema.Literal("cancel"),
    operationId: Schema.String,
  }),
])
type VolumeMoveInput = typeof VolumeMoveInputSchema.Type

const VolumeMoveOutcomeSchema = Schema.Struct({
  outcome: Schema.Literals(["moved", "copied", "paused", "canceled"]),
  destination: Schema.String,
})

const newOperationId = Effect.sync(
  () =>
    "sha256:" +
    Hex.encode(globalThis.crypto.getRandomValues(new Uint8Array(32))),
)

const runAt = (
  folderId: string,
  computer: string,
  command: VolumeMoveCommand,
) =>
  Effect.gen(function* () {
    const input = yield* decodeInput({
      protocol: 1,
      action: "moveAt",
      computer,
      command,
    }).pipe(Effect.mapError(() => unexpected))
    const result = yield* ask(folderId, input)
    if ("_tag" in result) return result
    if (!("kind" in result) || result.kind !== "replication")
      return yield* Effect.fail(unexpected)
    return result
  })

const requireReplication = (
  result: Effect.Success<ReturnType<typeof runAt>>,
): Effect.Effect<Replication, CreationFailure> =>
  "_tag" in result
    ? Effect.fail(creationFailure(result.message))
    : Effect.succeed(result)

const finishMove = (
  folderId: string,
  operationId: string,
  destination: string,
  changeHost: boolean,
) =>
  Effect.gen(function* () {
    let copiedBytes = 0
    let failures = 0
    for (;;) {
      const current = yield* Effect.result(placement(folderId))
      if (current._tag === "Failure") {
        if ((failures += 1) > RETRY_LIMIT)
          return yield* Effect.fail(current.failure)
        yield* report(folderId, {
          operationId,
          destination,
          phase: "copying",
          copiedBytes,
          reconnecting: true,
        })
        yield* Effect.sleep(RETRY_SPACING)
        continue
      }
      const { generation, moves } = current.success
      const move = moves.find((item) => item.operationId === operationId)
      if (move === undefined)
        return yield* Effect.fail(
          creationFailure("This copy was canceled or replaced."),
        )
      if (move.state === "ready" && !changeHost)
        return { outcome: "copied", destination } as const
      const phase = move.state === "copying" ? "copying" : "switching"
      yield* report(folderId, {
        operationId,
        destination,
        phase,
        copiedBytes,
        reconnecting: failures > 0,
      })
      const result = yield* runAt(folderId, destination, {
        protocol: 1,
        action: phase === "copying" ? "advance" : "move",
        generation,
        operationId,
      })
      if ("_tag" in result) {
        failures += 1
        const passing =
          result.code === "unavailable" || result.code === "stale_revision"
        if (!passing || failures > RETRY_LIMIT)
          return yield* Effect.fail(creationFailure(result.message))
        yield* Effect.sleep(RETRY_SPACING)
        continue
      }
      failures = 0
      if (result.move.state !== move.state) yield* placementChanged
      copiedBytes += Number(result.transferred)
      if (result.move.state === "confirmed")
        return { outcome: "moved", destination } as const
    }
  })

const moveVolume = (input: VolumeMoveInput) =>
  Effect.gen(function* () {
    const { folderId } = input
    if (input.step === "cancel") {
      pauseVolumeMove(folderId)
      const { writer, generation } = yield* placement(folderId)
      const canceled = yield* runAt(folderId, writer, {
        protocol: 1,
        action: "abort",
        generation,
        operationId: input.operationId,
      }).pipe(Effect.flatMap(requireReplication))
      yield* placementChanged
      return {
        outcome: "canceled",
        destination: canceled.move.destination,
      } as const
    }
    if (running.has(folderId))
      return yield* Effect.fail(
        creationFailure("Another copy of this Volume is already running."),
      )
    yield* report(folderId, {
      operationId: input.step === "continue" ? input.operationId : null,
      destination: input.destination,
      phase: "copying",
      copiedBytes: 0,
      reconnecting: false,
    })
    const paused = Effect.callback<void>((resume) => {
      const pause = () => resume(Effect.void)
      pauses.set(folderId, pause)
      return Effect.sync(() => {
        if (pauses.get(folderId) === pause) pauses.delete(folderId)
      })
    })
    const work = Effect.gen(function* () {
      if (input.step === "continue")
        return yield* finishMove(
          folderId,
          input.operationId,
          input.destination,
          input.changeHost,
        )
      const { writer, generation } = yield* placement(folderId)
      const operationId = yield* newOperationId
      const command = yield* decodeCommand({
        protocol: 1,
        action: "replicate",
        generation,
        operationId,
        destination: input.destination,
      }).pipe(Effect.mapError(() => unexpected))
      yield* runAt(folderId, writer, command).pipe(
        Effect.flatMap(requireReplication),
      )
      yield* placementChanged
      return yield* finishMove(
        folderId,
        operationId,
        input.destination,
        input.changeHost,
      )
    })
    return yield* Effect.raceFirst(
      work,
      paused.pipe(
        Effect.as({
          outcome: "paused",
          destination: input.destination,
        } as const),
      ),
    ).pipe(Effect.ensuring(report(folderId, undefined)))
  })

export const VolumeMoveAction = Action.define({
  id: "workspace.volume.move",
  input: VolumeMoveInputSchema,
  success: VolumeMoveOutcomeSchema,
  failure: CreationFailureSchema,
  requires: [OuterClientCreation],
  concurrency: { policy: "parallel" },
  outcomeFacts: foldersChangedFacts,
  diagnostics: {
    codec: Schema.Struct({ redacted: Schema.Literal(true) }),
    map: () => ({ redacted: true }),
  },
  failurePresentation: {
    codec: Schema.Struct({ label: Schema.String }),
    map: (failure) => ({ label: failure.message }),
  },
  run: ({ input }) => moveVolume(input),
})
