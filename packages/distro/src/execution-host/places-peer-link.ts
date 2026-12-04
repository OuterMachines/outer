import { personRef } from "@outer/gate/contracts/context-identity"
import {
  PLACE_NOTICE_PEER_PATH,
  PLACE_PEER_HOLD_MS,
  PLACE_PEER_PATH,
  PLACE_PEER_SCHEMA_VERSION,
  type PlacePeerAction,
  type PlacePeerReply,
  PlaceNoticePeerRequestSchema,
  PlacePeerRequestSchema,
} from "@outer/gate/contracts/place-peer"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import {
  Context,
  Data,
  Deferred,
  Duration,
  Effect,
  Layer,
  Option,
  Schema,
} from "effect"
import { askComputer } from "#outer/fleet/computer-peer-request"
import {
  askPeerLink,
  nextHeardOnPeerLink,
  peerLinkHeardWithin,
  pingPeerLink,
} from "#outer/fleet/peer-link"
import { ComputerAvailability } from "#outer/fleet/computer-availability"
import { peerHeard, peerProtocolGap } from "#outer/fleet/peer-protocol"
import {
  newerPlaceCallReason,
  olderPlaceCallReason,
} from "#outer/computers/computer-wording"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { ComputerKeyService } from "#outer/computers/computer-key"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"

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
  readonly away: (computerId: string) => Effect.Effect<boolean>
  readonly heard: (computerId: string) => Effect.Effect<boolean>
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
const REACHES_WITHIN = Duration.seconds(3)
const LINK_HEARD_WITHIN_MILLIS = 15_000
const LINK_ASKED_AFTER = Duration.millis(500)
const ANSWERED_WITHIN = Duration.sum(
  Duration.millis(PLACE_PEER_HOLD_MS),
  ANSWER_MARGIN,
)
const HOST_WORKS_FOR = Duration.minutes(10)

const HOST_WORKS_ON: ReadonlySet<PlacePeerAction["kind"]> = new Set([
  "open",
  "copy.update",
  "copy.hold",
  "copy.capture",
  "content",
  "tools",
])

export const placesPeerLinkLayer = Layer.effect(
  PlacesPeerLink,
  Effect.gen(function* () {
    const database = yield* Effect.serviceOption(SqliteGatewayDatabase)
    const local = yield* Effect.serviceOption(LocalComputerIdentity)
    const pairs = yield* Effect.serviceOption(OuterComputerPairingRepository)
    const keys = yield* Effect.serviceOption(ComputerKeyService)
    const availability = yield* Effect.serviceOption(ComputerAvailability)
    const provided = <A, E>(
      effect: Effect.Effect<
        A,
        E,
        SqliteGatewayDatabase | LocalComputerIdentity
      >,
    ) =>
      Option.isNone(database) || Option.isNone(local)
        ? Effect.fail(
            new PlacePeerFailure({
              reached: "no",
              message: "this computer cannot reach its other computers",
            }),
          )
        : effect.pipe(
            Effect.provideService(SqliteGatewayDatabase, database.value),
            Effect.provideService(LocalComputerIdentity, local.value),
            Option.isSome(pairs)
              ? Effect.provideService(
                  OuterComputerPairingRepository,
                  pairs.value,
                )
              : (given) => given,
            Option.isSome(keys)
              ? Effect.provideService(ComputerKeyService, keys.value)
              : (given) => given,
          )
    const away = (computerId: string) =>
      Option.isNone(availability)
        ? Effect.succeed(false)
        : availability.value.away([computerId]).pipe(
            Effect.map((found) => found.has(computerId)),
            Effect.orElseSucceed(() => false),
            Effect.flatMap((found) =>
              found && Option.isSome(database)
                ? Effect.map(
                    peerLinkHeardWithin(
                      database.value,
                      computerId,
                      LINK_HEARD_WITHIN_MILLIS,
                    ),
                    (heardOnLink) => !heardOnLink,
                  )
                : Effect.succeed(found),
            ),
          )
    const apart: PlacesPeerLinkApi["apart"] = (input) =>
      Effect.succeed(
        Option.flatMap(database, (held) => {
          const gap = peerProtocolGap(held, input.computerId)
          return gap === "paired-older"
            ? Option.some(olderPlaceCallReason(input.computer))
            : gap === "paired-newer"
              ? Option.some(newerPlaceCallReason(input.computer))
              : Option.none()
        }),
      )
    const heard = (computerId: string) =>
      Effect.succeed(
        Option.isSome(database) && peerHeard(database.value, computerId),
      )
    const send: PlacesPeerLinkApi["send"] = (input) =>
      Effect.gen(function* () {
        if (yield* away(input.computerId))
          return yield* new PlacePeerFailure({
            reached: "no",
            message: `${input.computer} is away`,
            transient: true,
          })
        const outOfStep = yield* apart(input)
        if (Option.isSome(outOfStep))
          return yield* new PlacePeerFailure({
            reached: "no",
            message: outOfStep.value,
          })
        if (
          (input.action.kind === "app_place" ||
            input.action.kind === "app_place.await" ||
            input.action.kind === "app_place.read" ||
            input.action.kind === "port" ||
            input.action.kind === "running") &&
          !(
            Option.isSome(database) &&
            peerHeard(database.value, input.computerId)
          )
        )
          return yield* new PlacePeerFailure({
            reached: "no",
            message: `${input.computer} has not been heard from since this computer started`,
          })
        const body = JSON.stringify(
          yield* Schema.encodeEffect(PlacePeerRequestSchema)({
            schemaVersion: PLACE_PEER_SCHEMA_VERSION,
            person: personRef(input.personId),
            taskId: input.taskId,
            placeId: input.placeId,
            action: input.action,
          }).pipe(
            Effect.mapError(
              (cause) =>
                new PlacePeerFailure({
                  reached: "no",
                  message: `the call could not be written for ${input.computer}: ${cause.message}`,
                }),
            ),
          ),
        )
        return yield* provided(
          askComputer({
            person: personRef(input.personId),
            computerId: input.computerId,
            computerName: input.computer,
            path: PLACE_PEER_PATH,
            body,
            request:
              input.action.kind === "copy.update" ||
              input.action.kind === "copy.hold"
                ? "place-copy.request"
                : "place.request",
            reply: "place.reply",
            timeout: ANSWERED_WITHIN,
            whileAnswering: {
              worksFor: HOST_WORKS_ON.has(input.action.kind)
                ? HOST_WORKS_FOR
                : ANSWERED_WITHIN,
            },
          }).pipe(
            Effect.mapError((cause) => {
              const notKnown =
                cause.callUnknown === true || cause.fieldsUnknown === true
              const fields: PlacePeerFailureFields = {
                reached:
                  cause.unreached === true || notKnown ? "no" : "unknown",
                message: cause.message.replace(/\.$/u, ""),
              }
              if (notKnown) fields.callUnknown = true
              if (cause.transient === true) fields.transient = true
              if (cause.slow === true) fields.slow = true
              return new PlacePeerFailure(fields)
            }),
            Effect.tapError((failure) =>
              failure.slow === true
                ? Effect.logWarning(
                    "A call to a place on another computer stalled while that computer answered this one; the computer and the place stay as they were.",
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
          ),
        )
      })
    const tell: PlacesPeerLinkApi["tell"] = (input) =>
      Effect.gen(function* () {
        const body = JSON.stringify(
          yield* Schema.encodeEffect(PlaceNoticePeerRequestSchema)({
            schemaVersion: PLACE_PEER_SCHEMA_VERSION,
            person: personRef(input.personId),
            taskId: input.taskId,
            key: input.key,
            text: input.text,
          }),
        )
        const told = yield* provided(
          askComputer({
            person: personRef(input.personId),
            computerId: input.computerId,
            computerName: input.computer,
            path: PLACE_NOTICE_PEER_PATH,
            body,
            request: "place-notice.request",
            reply: "place-notice.reply",
            timeout: ANSWER_MARGIN,
          }),
        )
        return told.kind === "told"
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning(
            "A background command's end in a place could not be told to the computer running its Task.",
            { taskId: input.taskId, computerId: input.computerId, cause },
          ).pipe(Effect.as(false)),
        ),
      )
    const answering: PlacesPeerLinkApi["answering"] = (computerId) =>
      Option.isNone(database)
        ? Effect.never
        : Effect.raceFirst(
            nextHeardOnPeerLink(database.value, computerId),
            pingPeerLink(database.value, computerId).pipe(
              Effect.andThen(Effect.never),
            ),
          )
    const linkAnswers = (computerId: string) =>
      Option.isNone(database)
        ? Effect.never
        : Effect.sleep(LINK_ASKED_AFTER).pipe(
            Effect.andThen(askPeerLink(database.value, computerId)),
            Effect.flatMap((link) =>
              link.kind === "answered" ? Effect.succeed(true) : Effect.never,
            ),
          )
    const reaches: PlacesPeerLinkApi["reaches"] = (input) =>
      Effect.gen(function* () {
        if (
          (yield* away(input.computerId)) ||
          Option.isSome(yield* apart(input))
        )
          return false
        const body = JSON.stringify(
          yield* Schema.encodeEffect(PlacePeerRequestSchema)({
            schemaVersion: PLACE_PEER_SCHEMA_VERSION,
            person: personRef(input.personId),
            taskId: input.taskId,
            placeId: input.placeId,
            action: { kind: "await", callId: `reaches:${input.taskId}` },
          }),
        )
        const linked = yield* Deferred.make<boolean>()
        yield* provided(
          Effect.raceFirst(
            askComputer({
              person: personRef(input.personId),
              computerId: input.computerId,
              computerName: input.computer,
              path: PLACE_PEER_PATH,
              body,
              request: "place.request",
              reply: "place.reply",
              timeout: REACHES_WITHIN,
            }),
            linkAnswers(input.computerId).pipe(
              Effect.flatMap((heard) => Deferred.succeed(linked, heard)),
              Effect.andThen(Effect.never),
            ),
          ).pipe(
            Effect.asVoid,
            Effect.catch((cause) =>
              cause.transient === true && cause.unreached !== true
                ? Effect.flatMap(Deferred.isDone(linked), (heard) =>
                    heard ? Effect.void : Effect.fail(cause),
                  )
                : Effect.fail(cause),
            ),
          ),
        )
        return true
      }).pipe(Effect.orElseSucceed(() => false))
    return PlacesPeerLink.of({
      send,
      tell,
      away,
      heard,
      apart,
      reaches,
      answering,
    })
  }),
)
