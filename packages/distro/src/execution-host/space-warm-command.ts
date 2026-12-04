import {
  type ContextIdentityRef,
  personRef,
} from "@outer/gate/contracts/context-identity"
import { SPACE_WARM_COMMAND } from "@outer/gate/contracts/journal-command"
import {
  type SpaceWarmResult,
  SpaceWarmCommandSchema,
  SpaceWarmResultSchema,
  SPACE_WARM_COMMAND_SCHEMA_VERSION,
} from "@outer/gate/contracts/journal-command-kinds"
import type { ComputerIdentityRef } from "@outer/gate/contracts/computer-identity"
import { ownerPrincipalRefsEqual } from "@outer/gate/contracts/owner-principal"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { canonicalJson } from "@outer/utils/canonical-json"
import { Clock, Data, Effect, Option, Schema } from "effect"
import { and, eq, lt } from "drizzle-orm"
import { durableIdentityDigest } from "#outer/crypto/hash"
import { outerCommandOutbox } from "#outer/database/command-outbox-schema"
import { withoutSqliteTransaction } from "#outer/database/sqlite-transaction"
import { TaskPlacePreparation } from "#outer/place/preparation"
import { pairedComputerOf } from "#outer/fleet/computer-peer-request"
import { SpacePlaceAttachments } from "#outer/execution-host/space-place-attachments"
import { ComputerAvailability } from "#outer/fleet/computer-availability"
import { latestGatewayInstanceOf } from "#outer/fleet/gateway-instance"
import { TaskPlacePrewarming } from "#outer/execution-host/task-prewarming"
import { holdSeatToWarmHere } from "#outer/execution-host/warm-seat"
import {
  type JournalCommandReceiveInput,
  JournalCommandRelayError,
} from "#outer/fleet/journal-command-relay"
import { asCommandPayload } from "#outer/fleet/computer-command-contract"
import { personCommandRequestedKind } from "#outer/journal/command-kinds"
import { withdrawOutboxCommand } from "#outer/journal/command-outbox"
import { JournalCommandConflict } from "#outer/journal/journal-service"
import {
  deliverPersonCommands,
  PersonCommandError,
  queuePersonCommand,
} from "#outer/journal/person-command"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { defaultRootFor } from "#outer/spaces/default-root"
import { conversationFolderBound } from "#outer/spaces/space-startup"
import { taskHasLiveAttempt } from "#outer/task/triggers/task-triggers"
import { TaskQueryService } from "#outer/task/queries/service"
import { viewerVisibleTask } from "#outer/task/queries/viewer-visible-task"
import { NO_TASK_CONTENT } from "#outer/task/projections/content"
import {
  managerComputerForNewTasks,
  newTasksThinkHere,
} from "#outer/task/composition/task-create-on-manager-computer"
import { AttemptSchedulerService } from "#outer/task/invocation/scheduler-contracts"
import { prebuildSpaceVmSetups } from "#outer/vm-setup/attached-places"

const SPACE_WARM_WINDOW_MS = 10 * 60_000
const SPACE_WARM_ARRIVAL_MS = 60_000
const SPACE_WARM_RETRY_SPACING = "1 second"

export class SpaceWarmCommandError extends Data.TaggedError(
  "SpaceWarmCommandError",
)<{
  readonly message: string
  readonly cause?: unknown
}> {}

const decodeCommand = Schema.decodeUnknownEffect(SpaceWarmCommandSchema, {
  onExcessProperty: "error",
})

const withdrawExpiredSpaceWarms = Effect.gen(function* () {
  const database = yield* SqliteGatewayDatabase
  const cutoff = new Date(
    (yield* Clock.currentTimeMillis) - SPACE_WARM_WINDOW_MS,
  ).toISOString()
  const expired = yield* database.db
    .select({ commandId: outerCommandOutbox.commandId })
    .from(outerCommandOutbox)
    .where(
      and(
        eq(outerCommandOutbox.kind, SPACE_WARM_COMMAND),
        lt(outerCommandOutbox.createdAt, cutoff),
      ),
    )
    .all()
  for (const row of expired)
    yield* withdrawOutboxCommand(database, row.commandId)
}).pipe(
  Effect.catch((cause) =>
    Effect.logInfo(
      "Space warmings older than ten minutes could not be withdrawn; the next delivery round tries again.",
      { cause },
    ),
  ),
)

export function deliverSpaceWarms(commandId?: string) {
  return withdrawExpiredSpaceWarms.pipe(
    Effect.andThen(deliverSpaceWarmsDue(commandId)),
  )
}

function deliverSpaceWarmsDue(commandId?: string) {
  return deliverPersonCommands({
    kind: SPACE_WARM_COMMAND,
    ...(commandId === undefined ? {} : { commandId }),
    address: (command) =>
      decodeCommand(command.payload).pipe(
        Effect.flatMap((payload) =>
          payload.commandId === command.commandId &&
          payload.holder.computerId === command.target
            ? Effect.succeed({ person: payload.person, holder: payload.holder })
            : Effect.fail(
                new SpaceWarmCommandError({
                  message:
                    "The queued Space warming changed the computer it names.",
                }),
              ),
        ),
      ),
  })
}

const askedInThisWindow = (cause: unknown) =>
  cause instanceof PersonCommandError &&
  cause.cause instanceof JournalCommandConflict

function warmSpaceOnComputer(input: {
  readonly person: ContextIdentityRef
  readonly holder: ComputerIdentityRef
  readonly spaceId: string
}) {
  return Effect.gen(function* () {
    const visitedAt = yield* Clock.currentTimeMillis
    const running = yield* latestGatewayInstanceOf(input.holder.computerId)
    const digest = yield* durableIdentityDigest("outer.space-warm.v1", [
      canonicalJson({
        person: input.person,
        holder: input.holder,
        spaceId: input.spaceId,
        window: Math.floor(visitedAt / SPACE_WARM_WINDOW_MS),
        ...(running === undefined ? {} : { running }),
      }),
    ])
    const commandId = `${SPACE_WARM_COMMAND}:sha256:${digest}`
    const queued = yield* queuePersonCommand({
      person: input.person,
      kind: SPACE_WARM_COMMAND,
      commandId,
      target: input.holder.computerId,
      payload: yield* asCommandPayload(SpaceWarmCommandSchema, {
        schemaVersion: SPACE_WARM_COMMAND_SCHEMA_VERSION,
        commandId,
        person: input.person,
        holder: input.holder,
        spaceId: input.spaceId,
        visitedAt: new Date(visitedAt).toISOString(),
      }),
    }).pipe(
      Effect.as(true),
      Effect.catchIf(askedInThisWindow, () =>
        Effect.logInfo(
          "This Space's warming was already asked of that computer in this window; it is not asked again.",
          { commandId },
        ).pipe(Effect.as(false)),
      ),
    )
    if (!queued) return
    yield* deliverSpaceWarms(commandId).pipe(
      Effect.catch((cause) =>
        Effect.logInfo(
          "A Space's warming awaits the computer it was sent to.",
          { commandId, cause },
        ),
      ),
    )
  }).pipe(
    Effect.catch((cause) =>
      Effect.logWarning(
        "A Space's warming could not be sent to another of the person's computers; its first Task there starts cold.",
        { spaceId: input.spaceId, holder: input.holder.computerId, cause },
      ),
    ),
  )
}

const warmSpacePlanHere = (input: {
  readonly spaceId: string
  readonly personId: string
}) =>
  Effect.serviceOption(AttemptSchedulerService).pipe(
    Effect.flatMap((scheduler) =>
      Option.isNone(scheduler)
        ? Effect.void
        : scheduler.value.warmSpacePlan(input).pipe(Effect.forkDetach),
    ),
    Effect.asVoid,
  )

const warmSpaceVmsHere = (spaceId: string) =>
  Effect.gen(function* () {
    const preparation = yield* Effect.serviceOption(TaskPlacePreparation)
    yield* prebuildSpaceVmSetups(spaceId)
    if (Option.isSome(preparation))
      yield* preparation.value.warmVmSpares(spaceId)
  })

const warmSpaceConversationHere = (input: {
  readonly spaceId: string
  readonly personId: string
}) =>
  Effect.gen(function* () {
    const preparation = yield* Effect.serviceOption(TaskPlacePreparation)
    if (Option.isSome(preparation))
      yield* preparation.value.warmSpaceWorkers(input.spaceId)
    yield* warmSpacePlanHere(input)
    yield* warmSpaceVmsHere(input.spaceId)
    const prewarming = yield* Effect.serviceOption(TaskPlacePrewarming)
    if (Option.isNone(prewarming)) return
    const root = yield* defaultRootFor({
      spaceId: input.spaceId,
      viewer: input.personId,
    })
    if (Option.isNone(root)) return
    if (
      !(yield* holdSeatToWarmHere({
        taskId: root.value.taskId,
        spaceId: input.spaceId,
      }))
    )
      return
    yield* conversationFolderBound(input.spaceId, root.value)
    yield* prewarming.value.warmAhead(root.value.taskId)
  })

export const warmSpaceHere = (input: {
  readonly spaceId: string
  readonly personId: string
}) =>
  warmSpaceConversationHere(input).pipe(
    Effect.asVoid,
    Effect.catch((cause) =>
      Effect.logInfo(
        "A Space's conversation could not be warmed on this computer; its first turn here prepares it.",
        { spaceId: input.spaceId, cause },
      ),
    ),
  )

const warmSpaceOnceItArrives = (input: {
  readonly spaceId: string
  readonly personId: string
}) =>
  Effect.gen(function* () {
    const availability = yield* Effect.serviceOption(ComputerAvailability)
    const arrived = yield* defaultRootFor({
      spaceId: input.spaceId,
      viewer: input.personId,
    }).pipe(
      Effect.flatMap((root) =>
        Option.isSome(root) || Option.isNone(availability)
          ? Effect.succeed(Option.isSome(root))
          : Effect.race(
              availability.value.nextPull,
              Effect.sleep(SPACE_WARM_RETRY_SPACING),
            ).pipe(Effect.as(false)),
      ),
      Effect.repeat({ until: (here) => here }),
      Effect.timeoutOrElse({
        duration: SPACE_WARM_ARRIVAL_MS,
        orElse: () =>
          Effect.logInfo(
            "A Space this computer was asked to warm did not arrive here in time to be warmed; its first Task here prepares it.",
            { code: "space_warm_not_arrived", spaceId: input.spaceId },
          ).pipe(Effect.as(false)),
      }),
    )
    if (!arrived) return
    if (yield* newTasksThinkHere(input.spaceId))
      yield* warmSpaceConversationHere(input)
    else yield* warmSpaceVmsHere(input.spaceId)
  }).pipe(
    Effect.catch((cause) =>
      Effect.logInfo(
        "A Space's conversation could not be warmed on this computer; its first turn here prepares it.",
        { spaceId: input.spaceId, cause },
      ),
    ),
  )

const warmSpaceElsewhere = (visit: {
  readonly spaceId: string
  readonly personId: string
}) =>
  Effect.gen(function* () {
    const attachments = yield* Effect.serviceOption(SpacePlaceAttachments)
    if (Option.isNone(attachments)) return
    const here = yield* attachments.value.localComputerId
    const space = yield* attachments.value.forSpace(visit.spaceId)
    const managerComputer = yield* managerComputerForNewTasks(visit.spaceId)
    const elsewhere = new Set(
      [
        ...Option.toArray(managerComputer),
        ...(space.places?.attached ?? []).map(
          (attached) => attached.computer.computerId,
        ),
      ].filter((computerId) => computerId !== here),
    )
    for (const computerId of elsewhere) {
      const paired = yield* pairedComputerOf({
        personId: visit.personId,
        computerId,
      })
      if (Option.isNone(paired)) continue
      yield* warmSpaceOnComputer({
        person: personRef(visit.personId),
        holder: { computerId },
        spaceId: visit.spaceId,
      })
    }
  })

const warmOnce = <R>(key: string, warm: Effect.Effect<boolean, never, R>) =>
  Effect.serviceOption(TaskPlacePrewarming).pipe(
    Effect.flatMap((prewarming) =>
      Option.isSome(prewarming)
        ? prewarming.value.once(key, warm)
        : Effect.asVoid(warm),
    ),
  )

const warmVisitedSpaceHere = (visit: {
  readonly spaceId: string
  readonly personId: string
}) =>
  Effect.gen(function* () {
    if (
      yield* newTasksThinkHere(visit.spaceId).pipe(
        Effect.orElseSucceed(() => false),
      )
    ) {
      yield* warmSpaceConversationHere(visit).pipe(
        Effect.catch((cause) =>
          Effect.logInfo(
            "A visited Space's conversation could not be warmed on this computer; its next turn here prepares it.",
            { spaceId: visit.spaceId, cause },
          ),
        ),
      )
      return
    }
    const preparation = yield* Effect.serviceOption(TaskPlacePreparation)
    if (Option.isSome(preparation))
      yield* preparation.value.warmSpaceWorkers(visit.spaceId)
    yield* warmSpaceVmsHere(visit.spaceId)
  })

export const warmVisitedSpace = (visit: {
  readonly spaceId: string
  readonly personId: string
}) =>
  warmOnce(
    `visit:${visit.personId}:${visit.spaceId}`,
    Effect.all([warmVisitedSpaceHere(visit), warmSpaceElsewhere(visit)], {
      concurrency: "unbounded",
      discard: true,
    }).pipe(
      Effect.as(true),
      Effect.catch((cause) =>
        Effect.logInfo(
          "A visited Space's places could not all be warmed; each warms with its first Task.",
          { spaceId: visit.spaceId, cause },
        ).pipe(Effect.as(false)),
      ),
    ),
  )

const warmOpenedThreadOnce = (opened: {
  readonly personId: string
  readonly taskId: string
}) =>
  Effect.gen(function* () {
    const prewarming = yield* Effect.serviceOption(TaskPlacePrewarming)
    if (Option.isNone(prewarming)) return false
    const found = yield* viewerVisibleTask({
      ownerPrincipal: personRef(opened.personId),
      queries: yield* TaskQueryService,
      taskId: opened.taskId,
      window: NO_TASK_CONTENT,
    })
    if (Option.isNone(found)) return false
    if (
      found.value.settlement?.lifecycle === "terminal" ||
      taskHasLiveAttempt(found.value)
    )
      return false
    return yield* prewarming.value.warmOpened(opened.taskId)
  }).pipe(
    Effect.catch((cause) =>
      Effect.logInfo(
        "An opened thread's Task could not be warmed on this computer; its next turn here prepares it.",
        { taskId: opened.taskId, cause },
      ).pipe(Effect.as(false)),
    ),
  )

export const warmOpenedThread = (opened: {
  readonly personId: string
  readonly taskId: string
}) => warmOnce(`thread:${opened.taskId}`, warmOpenedThreadOnce(opened))

export const limitedThreadWarm = <R>(
  personId: string,
  warm: Effect.Effect<void, never, R>,
) =>
  Effect.serviceOption(TaskPlacePrewarming).pipe(
    Effect.flatMap((prewarming) =>
      Option.isSome(prewarming)
        ? prewarming.value.threadWarm(personId, warm)
        : warm,
    ),
  )

export const warmSpaceAhead = (work: {
  readonly spaceId: string
  readonly personId: string
}) =>
  Effect.all(
    [
      warmSpaceElsewhere(work).pipe(
        Effect.catch((cause) =>
          Effect.logInfo(
            "A Space with work coming could not be warmed on its manager computer and every computer that hosts its places; each warms with its first Task there.",
            { spaceId: work.spaceId, cause },
          ),
        ),
      ),
      warmSpaceHere(work),
    ],
    { concurrency: "unbounded", discard: true },
  )

function encodeResult(result: SpaceWarmResult) {
  return asCommandPayload(SpaceWarmResultSchema, result).pipe(
    Effect.map((encoded) => ({ result: encoded })),
  )
}

export function receiveSpaceWarm(input: JournalCommandReceiveInput) {
  return Effect.gen(function* () {
    const payload = yield* decodeCommand(input.command.payload)
    const local = yield* (yield* LocalComputerIdentity).current()
    if (
      input.sourceEntry.kind !== personCommandRequestedKind.kind ||
      input.sourceEntry.subject !== payload.commandId ||
      input.command.commandId !== payload.commandId ||
      input.command.target !== payload.holder.computerId ||
      input.target.subject !== payload.holder.computerId ||
      input.target.spaceId !== null ||
      input.target.computer.computerId !== payload.holder.computerId ||
      payload.holder.computerId !== local.computerId
    )
      return yield* new JournalCommandRelayError({
        code: "refused",
        message:
          "The Space warming changed its signed source entry or the computer it names.",
      })
    const attachments = yield* SpacePlaceAttachments
    const owner = yield* attachments.hostOwner
    const paired = yield* pairedComputerOf({
      personId: payload.person.contextIdentityId,
      computerId: input.sourceComputer.computerId,
    })
    if (
      owner === null ||
      !ownerPrincipalRefsEqual(owner, payload.person) ||
      !ownerPrincipalRefsEqual(payload.person, input.sourceOwner) ||
      !ownerPrincipalRefsEqual(payload.person, input.target.owner) ||
      Option.isNone(paired)
    )
      return yield* encodeResult({
        kind: "refused",
        message:
          "Only the person whose computer this is warms it, from their own computers.",
      })
    const now = yield* Clock.currentTimeMillis
    if (now - Date.parse(payload.visitedAt) > SPACE_WARM_WINDOW_MS)
      return yield* encodeResult({ kind: "accepted" })
    const context = withoutSqliteTransaction(
      yield* Effect.context(),
      yield* SqliteGatewayDatabase,
    )
    yield* Effect.logInfo(
      "A Space opened on another computer is warmed here.",
      {
        code: "space_warm_received",
        spaceId: payload.spaceId,
        from: input.sourceComputer.computerId,
      },
    )
    yield* warmSpaceOnceItArrives({
      spaceId: payload.spaceId,
      personId: payload.person.contextIdentityId,
    }).pipe(Effect.provide(context), Effect.forkDetach)
    return yield* encodeResult({ kind: "accepted" })
  }).pipe(
    Effect.mapError((cause) =>
      cause instanceof JournalCommandRelayError
        ? cause
        : new JournalCommandRelayError({
            message: "This computer could not take the Space's warming yet.",
            cause,
          }),
    ),
  )
}
