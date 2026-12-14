import { commandAdoptionKey } from "#outer/task/core/command-child"
import { LeadChannelEndpoint } from "#outer/lead/lead-channel-end"
import { activeOfflineBirth } from "#outer/lead/offline-task"
import { personRef } from "@outer/gate/contracts/context-identity"
import {
  leadOwnerId,
  leadTaskHolderKey,
  LeadTaskHolderSchema,
} from "@outer/gate/contracts/lead"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, eq } from "drizzle-orm"
import {
  PLACE_PEER_COPY_CHANGES,
  PLACE_PEER_HOLD_MS,
  PLACE_PEER_SCHEMA_VERSION,
  type PlacePeerAction,
  type PlacePeerReply,
} from "@outer/gate/contracts/place-peer"
import type { PlaceError, PlacePortDialed } from "@outer/services/place"
import {
  Context,
  Data,
  Duration,
  Effect,
  Layer,
  Option,
  Schema,
  type Stream,
} from "effect"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"
import {
  PlacesChannels,
  type PlacesChannelFailure,
} from "#outer/execution-host/places-channel"
import { outerLeadFeed, outerLeadObjects } from "#outer/lead/lead-schema"
import { readTaskSpaceId } from "#outer/roots/root-space"
import { spaceOwnerPrincipalOf } from "#outer/roots/tenancy-owner-repository"
import { readSpaceIdentity } from "#outer/spaces/space-identity"
import { TaskHolders } from "#outer/lead/task-holders"

const decodeHolder = Schema.decodeUnknownOption(
  Schema.fromJsonString(LeadTaskHolderSchema),
)

const taskHolding = (taskId: string) =>
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const place = yield* readTaskSpaceId({ taskId })
    if (place === undefined) return undefined
    const space = yield* readSpaceIdentity(database, place.spaceId)
    if (space === undefined) return undefined
    return and(
      eq(outerLeadObjects.owner, leadOwnerId(spaceOwnerPrincipalOf(space))),
      eq(outerLeadObjects.key, leadTaskHolderKey(taskId)),
    )
  })

export const copiedTaskHolder = (taskId: string) =>
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const holding = yield* taskHolding(taskId)
    if (holding === undefined) return undefined
    const row = yield* database.db
      .select({ valueJson: outerLeadObjects.valueJson })
      .from(outerLeadObjects)
      .where(holding)
      .get()
    return row === undefined
      ? undefined
      : Option.getOrUndefined(decodeHolder(row.valueJson))?.computer
  }).pipe(Effect.orElseSucceed(() => undefined))

export const copiedTaskRelease = (taskId: string, computer: string) =>
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const holding = yield* taskHolding(taskId)
    if (holding === undefined) return undefined
    return yield* database.db
      .select({
        owner: outerLeadObjects.owner,
        revision: outerLeadObjects.revision,
      })
      .from(outerLeadObjects)
      .innerJoin(
        outerLeadFeed,
        and(
          eq(outerLeadFeed.owner, outerLeadObjects.owner),
          eq(outerLeadFeed.revision, outerLeadObjects.revision),
        ),
      )
      .where(
        and(
          holding,
          eq(outerLeadObjects.valueJson, "null"),
          eq(outerLeadFeed.author, computer),
          eq(outerLeadFeed.kind, "write"),
          eq(outerLeadFeed.objectKey, outerLeadObjects.key),
        ),
      )
      .get()
  }).pipe(Effect.orElseSucceed(() => undefined))

type PlacePeerFailureFields = {
  reached: "no" | "unknown"
  message: string
  callUnknown?: true
  transient?: true
  slow?: true
}

export class PlacePeerFailure extends Data.TaggedError("PlacePeerFailure")<{
  readonly reached: "no" | "unknown"
  readonly message: string
  readonly callUnknown?: true
  readonly transient?: true
  readonly slow?: true
}> {}

type PlacesPeerLinkApi = {
  readonly quality: LeadChannelEndpoint["Service"]["quality"]
  readonly offline: LeadChannelEndpoint["Service"]["offline"]["view"]
  readonly send: (input: {
    readonly computerId: string
    readonly computer: string
    readonly personId: string
    readonly taskId: string
    readonly placeId: string
    readonly action: PlacePeerAction
  }) => Effect.Effect<PlacePeerReply, PlacePeerFailure>
  readonly tell: (input: {
    readonly computerId: string
    readonly computer: string
    readonly personId: string
    readonly taskId: string
    readonly key: string
    readonly text: string
  }) => Effect.Effect<boolean>
  readonly dialPort: (input: {
    readonly computerId: string
    readonly personId: string
    readonly spaceId: string
    readonly taskId: string
    readonly placeId: string
    readonly port: number
  }) => Effect.Effect<PlacePortDialed, PlaceError>
  readonly away: (computerId: string) => Effect.Effect<boolean>
  readonly anyAway: Effect.Effect<boolean>
  readonly heard: (computerId: string) => Effect.Effect<boolean>
  readonly reachChanged: Stream.Stream<string>
  readonly holdsHere: (taskId: string) => boolean
  readonly apart: (input: {
    readonly computerId: string
    readonly computer: string
  }) => Effect.Effect<Option.Option<string>>
  readonly reaches: (input: {
    readonly computerId: string
    readonly computer: string
    readonly personId: string
    readonly taskId: string
    readonly placeId: string
  }) => Effect.Effect<boolean>
  readonly answering: (computerId: string) => Effect.Effect<void>
}

export class PlacesPeerLink extends Context.Service<
  PlacesPeerLink,
  PlacesPeerLinkApi
>()("@outer/distro/PlacesPeerLink") {}

const ANSWER_MARGIN = Duration.seconds(20)
const RESUME_MARGIN = Duration.seconds(30)
const REACHES_WITHIN = Duration.seconds(3)

export const FOLLOWING_OPERATIONS: ReadonlySet<string> = new Set([
  "process.output",
  "process.status",
  "process.write",
  "process.close_stdin",
  "process.stop",
  "process.job",
  "process.job_ended",
  "pull",
])

const SERVED_OPERATIONS: ReadonlySet<string> = new Set([
  ...FOLLOWING_OPERATIONS,
  "file.read",
  "file.list",
  "file.stat",
  "file.realpath",
  "file.message",
  "session",
])

const STARTING_ACTIONS: ReadonlySet<PlacePeerAction["kind"]> = new Set([
  "open",
  "close",
  "content",
  "copy.keep",
  "copy.image",
  "copy.update",
  "copy.hold",
  "port",
  "app_place",
])

const startsWork = (action: PlacePeerAction) => {
  if (action.kind === "call")
    return !SERVED_OPERATIONS.has(action.operation.kind)
  if (action.kind === "tools") return "spec" in action.server
  if (action.kind === "vm") return action.op !== "list"
  return STARTING_ACTIONS.has(action.kind)
}

const CHANGING_OPERATIONS: ReadonlySet<string> = new Set([
  "process.write",
  "process.close_stdin",
  "process.stop",
])

export const commandTransferOperation = (action: PlacePeerAction) => {
  if (action.kind !== "call" || action.receiptAttemptId !== undefined)
    return undefined
  const operation = action.operation
  if (!("processId" in operation)) return undefined
  const key = operation.processId
  if (!commandAdoptionKey(key) || key.split(":").length !== 4) return undefined
  if (operation.kind === "process.stop")
    return action.toolCallId === "stop-" + key
      ? { kind: "process.stop" as const, processId: key }
      : undefined
  if (
    operation.kind !== "process.output" &&
    operation.kind !== "process.status"
  )
    return undefined
  return action.toolCallId === "follow-" + key ? operation : undefined
}

export const changesWork = (action: PlacePeerAction) =>
  startsWork(action) ||
  commandTransferOperation(action) !== undefined ||
  (action.kind === "call" && CHANGING_OPERATIONS.has(action.operation.kind))

const ANSWERED_WITHIN = Duration.sum(
  Duration.sum(Duration.millis(PLACE_PEER_HOLD_MS), ANSWER_MARGIN),
  RESUME_MARGIN,
)
const HOST_WORKS_FOR = Duration.minutes(10)

const HOST_WORKS_ON: ReadonlySet<PlacePeerAction["kind"]> = new Set([
  "open",
  "copy.update",
  "copy.hold",
  "copy.capture",
  "copy.keep",
  "content",
  "tools",
])

const BULK: ReadonlySet<PlacePeerAction["kind"]> = new Set([
  "content",
  "copy.read",
  "app_place.read",
])

const LONG_WAIT_OPERATIONS: ReadonlySet<string> = new Set([
  "process.output",
  "process.run",
  "pull",
])

const LONG_WAIT_SLOW_AFTER_MS = PLACE_PEER_HOLD_MS + 5_000

const isCopyChange = (
  action: PlacePeerAction,
): action is Extract<
  PlacePeerAction,
  { readonly kind: (typeof PLACE_PEER_COPY_CHANGES)[number] }
> => action.kind === "copy.update" || action.kind === "copy.hold"

const peerFailureOf = (
  computer: string,
  failure: PlacesChannelFailure,
): PlacePeerFailure => {
  const fields: PlacePeerFailureFields = {
    reached: failure.reached,
    message:
      failure.away === true
        ? `${computer} is away`
        : failure.message.replace(/\.$/u, ""),
  }
  if (failure.callUnknown === true) fields.callUnknown = true
  if (failure.transient === true) fields.transient = true
  if (failure.slow === true) fields.slow = true
  return new PlacePeerFailure(fields)
}

export const placesPeerLinkLayer = Layer.effect(
  PlacesPeerLink,
  Effect.gen(function* () {
    const channels = yield* PlacesChannels
    const endpoint = yield* LeadChannelEndpoint
    const pairings = yield* OuterComputerPairingRepository
    const database = yield* SqliteGatewayDatabase
    const identity = yield* LocalComputerIdentity
    const holders = yield* Effect.serviceOption(TaskHolders)
    const holderClaim = (taskId: string, ending: boolean) =>
      Effect.gen(function* () {
        if (Option.isSome(holders)) {
          const written = (yield* holders.value.heldClaims).find(
            (held) => held.taskId === taskId,
          )
          if (written !== undefined)
            return {
              revision: written.revision,
              owner: leadOwnerId(written.owner),
            }
        }
        const self = yield* identity.current().pipe(Effect.option)
        if (Option.isNone(self)) return undefined
        const rows = yield* database.db
          .select({
            owner: outerLeadObjects.owner,
            valueJson: outerLeadObjects.valueJson,
            revision: outerLeadObjects.revision,
          })
          .from(outerLeadObjects)
          .where(eq(outerLeadObjects.key, leadTaskHolderKey(taskId)))
          .all()
          .pipe(Effect.orElseSucceed(() => []))
        const mine = rows.find((row) =>
          Option.match(decodeHolder(row.valueJson), {
            onNone: () => false,
            onSome: (holder) => holder.computer === self.value.computerId,
          }),
        )
        if (mine !== undefined)
          return { revision: mine.revision, owner: mine.owner }
        if (!ending) return undefined
        return yield* copiedTaskRelease(taskId, self.value.computerId).pipe(
          Effect.provideService(SqliteGatewayDatabase, database),
        )
      })
    const send: PlacesPeerLinkApi["send"] = (input) => {
      const lane = BULK.has(input.action.kind) ? "bulk" : "calls"
      const within = HOST_WORKS_ON.has(input.action.kind)
        ? HOST_WORKS_FOR
        : ANSWERED_WITHIN
      const fields = {
        schemaVersion: PLACE_PEER_SCHEMA_VERSION,
        person: personRef(input.personId),
        taskId: input.taskId,
        placeId: input.placeId,
      } as const
      const changes = changesWork(input.action)
      const claimed = holderClaim(
        input.taskId,
        input.action.kind === "close" && input.action.settled,
      )
      const notHeld = Effect.succeed({
        kind: "refused",
        message: `This computer no longer holds Task ${input.taskId}, so it asked ${input.computer} to change nothing.`,
      } satisfies PlacePeerReply)
      const longWait =
        input.action.kind === "await" ||
        (input.action.kind === "call" &&
          LONG_WAIT_OPERATIONS.has(input.action.operation.kind))
      const target = {
        personId: input.personId,
        computerId: input.computerId,
        offer: "places",
        lane,
        within,
        label:
          input.action.kind === "call"
            ? `call ${input.action.operation.kind}`
            : input.action.kind,
        starts: startsWork(input.action),
        slowAfterMs: longWait ? LONG_WAIT_SLOW_AFTER_MS : undefined,
      } as const
      const action = input.action
      const asked = Effect.gen(function* () {
        const claim = yield* claimed
        const self =
          claim === undefined
            ? yield* identity.current().pipe(Effect.option)
            : Option.none()
        const birth = Option.isSome(self)
          ? yield* activeOfflineBirth(
              database,
              input.personId,
              input.taskId,
              self.value.computerId,
            ).pipe(Effect.orElseSucceed(() => undefined))
          : undefined
        if (claim === undefined && birth === undefined && changes) {
          if (
            action.kind !== "close" ||
            !action.settled ||
            !action.terminal ||
            Option.isNone(self)
          )
            return yield* notHeld
          const confirmed = yield* activeOfflineBirth(
            database,
            input.personId,
            input.taskId,
            self.value.computerId,
            "confirmed",
          ).pipe(Effect.orElseSucceed(() => undefined))
          if (!confirmed) return yield* notHeld
        }
        const authority =
          claim !== undefined
            ? { claim }
            : birth !== undefined
              ? { offlineBirth: birth }
              : {}
        return yield* isCopyChange(action)
          ? channels.ask({
              ...target,
              name: "place-copy.request",
              value: { ...fields, ...authority, action },
            })
          : channels.ask({
              ...target,
              name: "place.request",
              value: { ...fields, ...authority, action },
            })
      })
      return asked.pipe(
        Effect.mapError((failure) => peerFailureOf(input.computer, failure)),
        Effect.tapError((failure) =>
          failure.slow === true
            ? Effect.logWarning(
                "A call to a place on another computer stalled while its channel stayed open; the computer and the place stay as they were.",
                {
                  event: "place.call_stalled",
                  computerId: input.computerId,
                  taskId: input.taskId,
                  placeId: input.placeId,
                  action: input.action.kind,
                  reason: failure.message,
                },
              )
            : Effect.void,
        ),
      )
    }
    const tell: PlacesPeerLinkApi["tell"] = (input) =>
      channels
        .ask({
          personId: input.personId,
          computerId: input.computerId,
          offer: "places",
          lane: "calls",
          name: "place-notice.request",
          value: {
            schemaVersion: PLACE_PEER_SCHEMA_VERSION,
            person: personRef(input.personId),
            taskId: input.taskId,
            key: input.key,
            text: input.text,
          },
          within: ANSWER_MARGIN,
        })
        .pipe(
          Effect.map((told) => told.kind === "told"),
          Effect.catchCause((cause) =>
            Effect.logWarning(
              "A background command's end in a place could not be told to the computer running its Task.",
              { taskId: input.taskId, computerId: input.computerId, cause },
            ).pipe(Effect.as(false)),
          ),
        )
    const anyAway = pairings.listActivePairedComputers().pipe(
      Effect.map((paired) =>
        paired
          .filter((pair) => pair.status === "active" && pair.revokedAt === null)
          .map((pair) => pair.peer.computerId),
      ),
      Effect.orElseSucceed((): ReadonlyArray<string> => []),
      Effect.flatMap((computerIds) =>
        Effect.forEach(computerIds, channels.away).pipe(
          Effect.map((away) => away.includes(true)),
        ),
      ),
    )
    const reaches: PlacesPeerLinkApi["reaches"] = (input) =>
      channels
        .ask({
          personId: input.personId,
          computerId: input.computerId,
          offer: "places",
          lane: "calls",
          name: "place.request",
          value: {
            schemaVersion: PLACE_PEER_SCHEMA_VERSION,
            person: personRef(input.personId),
            taskId: input.taskId,
            placeId: input.placeId,
            action: { kind: "await", callId: `reaches:${input.taskId}` },
          },
          within: REACHES_WITHIN,
        })
        .pipe(
          Effect.as(true),
          Effect.orElseSucceed(() => false),
        )
    return PlacesPeerLink.of({
      quality: endpoint.quality,
      offline: endpoint.offline.view,
      send,
      tell,
      dialPort: channels.dialPort,
      away: channels.away,
      anyAway,
      heard: channels.heard,
      reachChanged: channels.reachChanged,
      holdsHere: (taskId) =>
        Option.isSome(holders) && holders.value.holdsHere(taskId),
      apart: (input) => channels.apart(input.computerId),
      reaches,
      answering: channels.answering,
    })
  }),
)
