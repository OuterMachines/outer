import {
  DELEGATED_TASK_COMMAND,
  DelegatedTaskCommandSchema,
  MEMBER_TURN_COMMAND,
  MemberTurnPayloadSchema,
} from "@outer/gate/contracts/journal-command-kinds"
import { resolveDelegationRoute } from "#outer/spaces/subtree/delegated-task-command"
import {
  FleetFactSyncMessageFileRequestSchema,
  type FleetFactSyncMessageFileRequest,
  FleetFactSyncMessageFileResponseSchema,
  FLEET_FACT_SYNC_PROTOCOL_VERSION,
  type FleetFactSyncMessageFileRange,
} from "@outer/gate/contracts/fleet-fact-sync"
import { personRef } from "@outer/gate/contracts/context-identity"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { readJournalEntry } from "#outer/journal/record-reads"
import {
  ComputerAuthContextSchema,
  type GatewayAuthContext,
} from "@outer/gate/contracts/users-auth"
import {
  Clock,
  Context,
  Data,
  Effect,
  Layer,
  Option,
  Schema,
  Semaphore,
} from "effect"
import { ContextIdentityPersistenceRepository } from "#outer/database/context-identity-repository"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { ContentObjects } from "#outer/content-objects/content-objects"
import { base64OfBytes } from "#outer/shared/base64"
import { ConversationReader } from "#outer/conversation/conversation-reader"
import { messageFileNamedByEntry } from "#outer/conversation/message-file-read"
import { uploadOfPart } from "#outer/conversation/turn-attachments"
import {
  commandRequestedKind,
  CommandRequestedSchema,
  personCommandRequestedKind,
} from "#outer/journal/command-kinds"
import { loadOutboxCommand } from "#outer/journal/command-outbox"
import type { JournalEntry } from "#outer/journal/entry"
import { filesOfAsk } from "#outer/fleet/carried-message-files"
import { LeadMembers } from "#outer/lead/lead-members"
import { TaskHolders } from "#outer/lead/task-holders"
import { memberAccessRevoked } from "#outer/spaces/space-member-access"
import {
  TaskCommandAddressedSchema,
  taskCommandAddressedKind,
} from "#outer/task/core/addressed-command-kinds"
import { memberTurnHolder } from "#outer/task/ingress/member-turn"
import {
  TASK_ASK_COMMAND,
  TASK_COMMAND_RELAY,
  TaskAskCommandSchema,
  TaskCommandRelayPayloadSchema,
} from "@outer/gate/contracts/journal-command-kinds"

export class FleetBlobPeerExchangeError extends Data.TaggedError(
  "FleetBlobPeerExchangeError",
)<{
  readonly code: "transfer_refused" | "content_unavailable"
  readonly message: string
}> {}

const refuse = (message: string) =>
  Effect.fail(
    new FleetBlobPeerExchangeError({ code: "transfer_refused", message }),
  )

const decodeComputerAuth = Schema.decodeUnknownOption(ComputerAuthContextSchema)

const makeFleetBlobPeerExchange = Effect.gen(function* () {
  const database = yield* SqliteGatewayDatabase
  const local = yield* LocalComputerIdentity
  const pairings = yield* OuterComputerPairingRepository
  const identities = yield* ContextIdentityPersistenceRepository
  const transfers = yield* Semaphore.make(2)
  const members = yield* LeadMembers
  const holders = yield* TaskHolders
  const objects = yield* ContentObjects
  const conversations = yield* ConversationReader
  const memberTurns = yield* Effect.context<
    | Effect.Services<ReturnType<typeof memberTurnHolder>>
    | Effect.Services<ReturnType<typeof resolveDelegationRoute>>
  >()
  const digestsOfSignedMemberTurn = (
    entry: JournalEntry,
    current: {
      readonly target: { readonly computerId: string }
      readonly peerComputerId: string
      readonly person: { readonly contextIdentityId: string }
    },
  ) =>
    Effect.gen(function* () {
      if (
        entry.kind !== personCommandRequestedKind.kind ||
        entry.writtenBy.computer.computerId !== current.target.computerId ||
        entry.writtenBy.owner.kind !== "context_identity" ||
        entry.writtenBy.owner.contextIdentityId !==
          current.person.contextIdentityId
      )
        return Option.none<ReadonlySet<string>>()
      const command = yield* loadOutboxCommand(database, entry.subject)
      if (
        command === null ||
        command.kind !== MEMBER_TURN_COMMAND ||
        command.sourceEntryId !== entry.entryId
      )
        return Option.none<ReadonlySet<string>>()
      const payload = yield* Schema.decodeUnknownEffect(
        MemberTurnPayloadSchema,
      )(command.payload)
      if (payload.person.contextIdentityId !== current.person.contextIdentityId)
        return Option.none<ReadonlySet<string>>()
      const holder = yield* memberTurnHolder(payload).pipe(
        Effect.provide(memberTurns),
        Effect.option,
      )
      return Option.isSome(holder) &&
        holder.value.computerId === current.peerComputerId
        ? Option.some<ReadonlySet<string>>(
            new Set(
              payload.turn.submission.parts.flatMap((part) =>
                Option.toArray(uploadOfPart(part)).map(
                  (upload) => upload.contentSha256,
                ),
              ),
            ),
          )
        : Option.none<ReadonlySet<string>>()
    })
  const digestsOfDelegatedFiles = (
    entry: JournalEntry,
    current: {
      readonly target: { readonly computerId: string }
      readonly peerComputerId: string
      readonly person: { readonly contextIdentityId: string }
    },
  ) =>
    Effect.gen(function* () {
      if (
        entry.kind !== commandRequestedKind.kind ||
        entry.writtenBy.computer.computerId !== current.target.computerId ||
        entry.writtenBy.owner.kind !== "context_identity" ||
        entry.writtenBy.owner.contextIdentityId !==
          current.person.contextIdentityId
      )
        return Option.none<ReadonlySet<string>>()
      const requested = yield* Schema.decodeUnknownEffect(
        CommandRequestedSchema,
      )(entry.value)
      const command = yield* loadOutboxCommand(database, requested.commandId)
      if (
        command === null ||
        command.kind !== DELEGATED_TASK_COMMAND ||
        command.sourceEntryId !== entry.entryId
      )
        return Option.none<ReadonlySet<string>>()
      const payload = yield* Schema.decodeUnknownEffect(
        DelegatedTaskCommandSchema,
      )(command.payload)
      const route = yield* resolveDelegationRoute(payload.targetSpaceId).pipe(
        Effect.provide(memberTurns),
      )
      return route.kind === "remote" &&
        route.computer.computerId === current.peerComputerId
        ? Option.some<ReadonlySet<string>>(
            new Set(
              [
                ...(payload.fileHandoff ?? []).flatMap(
                  (handoff) => handoff.files,
                ),
                ...(payload.forwarded ?? []).flatMap((turn) => turn.files),
              ].map((file) => file.sha256),
            ),
          )
        : Option.none<ReadonlySet<string>>()
    })
  const digestsOfRelayedFiles = (
    entry: JournalEntry,
    current: {
      readonly target: { readonly computerId: string }
      readonly person: { readonly contextIdentityId: string }
    },
  ) =>
    Effect.gen(function* () {
      if (
        entry.kind !== personCommandRequestedKind.kind ||
        entry.writtenBy.computer.computerId !== current.target.computerId
      )
        return Option.none<ReadonlySet<string>>()
      const requested = yield* Schema.decodeUnknownEffect(
        CommandRequestedSchema,
      )(entry.value)
      const command = yield* loadOutboxCommand(database, requested.commandId)
      if (command === null || command.sourceEntryId !== entry.entryId)
        return Option.none<ReadonlySet<string>>()
      if (command.kind === TASK_COMMAND_RELAY) {
        const payload = yield* Schema.decodeUnknownEffect(
          TaskCommandRelayPayloadSchema,
        )(command.payload)
        return payload.person.contextIdentityId ===
          current.person.contextIdentityId &&
          payload.command.kind === "task.turn"
          ? Option.some<ReadonlySet<string>>(
              new Set(
                (payload.command.fromTask?.files ?? []).map(
                  (file) => file.sha256,
                ),
              ),
            )
          : Option.none<ReadonlySet<string>>()
      }
      if (command.kind !== TASK_ASK_COMMAND)
        return Option.none<ReadonlySet<string>>()
      const payload = yield* Schema.decodeUnknownEffect(TaskAskCommandSchema)(
        command.payload,
      )
      return payload.person.contextIdentityId ===
        current.person.contextIdentityId && payload.ask.kind === "graph"
        ? Option.some<ReadonlySet<string>>(
            new Set(
              (payload.ask.forwarded ?? []).flatMap((forwarded) =>
                forwarded.turns.flatMap((turn) =>
                  turn.files.map((file) => file.sha256),
                ),
              ),
            ),
          )
        : Option.none<ReadonlySet<string>>()
    })
  const addressedReader = (
    entry: JournalEntry,
    current: {
      readonly target: { readonly computerId: string }
      readonly peerComputerId: string
      readonly person: { readonly contextIdentityId: string }
    },
  ) =>
    Effect.gen(function* () {
      const owner = entry.writtenBy.owner
      const personId = current.person.contextIdentityId
      if (
        entry.writtenBy.computer.computerId !== current.target.computerId ||
        owner.kind !== "context_identity" ||
        owner.contextIdentityId !== personId ||
        entry.author.kind !== "person" ||
        entry.author.person.contextIdentityId !== personId ||
        entry.scope.kind !== "space" ||
        entry.task !== entry.subject
      )
        return yield* refuse(
          "Only the person's own signed Task command can carry these files.",
        )
      const spaceId = entry.scope.space.spaceId
      const command = yield* Schema.decodeUnknownEffect(
        TaskCommandAddressedSchema,
      )(entry.value)
      const matches = (
        payload: {
          readonly commandId: string
          readonly person: { readonly contextIdentityId: string }
          readonly spaceId: string
        },
        taskId: string,
      ) =>
        payload.commandId === command.commandId &&
        payload.person.contextIdentityId === personId &&
        payload.spaceId === spaceId &&
        taskId === entry.subject
      const files = yield* Effect.gen(function* () {
        if (command.kind === TASK_COMMAND_RELAY) {
          const payload = yield* Schema.decodeUnknownEffect(
            TaskCommandRelayPayloadSchema,
          )(command.payload, { onExcessProperty: "error" })
          const turn = payload.command
          if (
            turn.kind === "task.turn" &&
            matches(payload, payload.taskId) &&
            turn.taskId === payload.taskId &&
            command.sentBy ===
              (turn.fromTask?.channel === undefined
                ? payload.sentBy
                : "channel")
          )
            return turn.fromTask?.files ?? []
        }
        if (command.kind === TASK_ASK_COMMAND && command.sentBy === "runtime") {
          const payload = yield* Schema.decodeUnknownEffect(
            TaskAskCommandSchema,
          )(command.payload, { onExcessProperty: "error" })
          if (matches(payload, payload.rootId)) return filesOfAsk(payload.ask)
        }
        return yield* refuse(
          "The addressed command does not name a matching Task turn or request.",
        )
      })
      const authorize = Effect.gen(function* () {
        const computer = current.peerComputerId
        const holder = yield* holders.holder({ owner, taskId: entry.subject })
        if (
          Option.isNone(holder) ||
          holder.value.computer !== computer ||
          Option.isNone(yield* members.keyOf({ owner, computer })) ||
          (yield* memberAccessRevoked(database, {
            spaceId,
            memberId: personId,
          }))
        )
          yield* refuse(
            "Only the current Task holder with access to its Space can receive an addressed file.",
          )
      })
      return { digests: new Set(files.map((file) => file.sha256)), authorize }
    })
  const readMessageFileRanges = (
    request: FleetFactSyncMessageFileRequest,
    current: {
      readonly target: { readonly computerId: string }
      readonly peerComputerId: string
      readonly person: { readonly contextIdentityId: string }
    },
  ) =>
    Effect.gen(function* () {
      const entry = yield* readJournalEntry({
        database,
        entryId: request.entryId,
      })
      if (entry === null)
        return yield* refuse("The named message entry is not held here.")
      const addressed =
        entry.kind === taskCommandAddressedKind.kind
          ? yield* addressedReader(entry, current)
          : undefined
      const authorize = addressed?.authorize ?? Effect.void
      yield* authorize
      const signed = yield* Effect.gen(function* () {
        if (addressed !== undefined)
          return Option.some<ReadonlySet<string>>(addressed.digests)
        const member = yield* digestsOfSignedMemberTurn(entry, current)
        if (Option.isSome(member)) return member
        const delegated = yield* digestsOfDelegatedFiles(entry, current)
        if (Option.isSome(delegated)) return delegated
        return yield* digestsOfRelayedFiles(entry, current)
      })
      const ranges: Array<FleetFactSyncMessageFileRange> = []
      let remaining = request.maxBytes
      for (const object of request.objects) {
        const named = Option.isSome(signed)
          ? signed.value.has(object.contentDigest)
          : Option.isSome(
              yield* messageFileNamedByEntry({
                reader: {
                  kind: "person",
                  personId: current.person.contextIdentityId,
                },
                entryId: entry.entryId,
                sha256: object.contentDigest,
              }).pipe(Effect.provideService(ConversationReader, conversations)),
            )
        if (!named)
          return yield* refuse(
            "A file's bytes are carried only for a turn this computer signed for the asking computer, or a message entry its person may read, that names the file.",
          )
        const held = yield* objects
          .stat(object.contentDigest)
          .pipe(Effect.orElseSucceed(() => Option.none()))
        if (Option.isNone(held)) {
          ranges.push({ kind: "absent", contentDigest: object.contentDigest })
          continue
        }
        const totalBytes = held.value.byteLength
        if (object.offset > totalBytes)
          return yield* refuse("The requested file range starts past its end.")
        if (remaining === 0 && totalBytes > object.offset) break
        const read = yield* objects
          .readRange({
            contentAddress: object.contentDigest,
            offset: object.offset,
            maxBytes: Math.min(remaining, totalBytes - object.offset),
          })
          .pipe(Effect.option)
        if (Option.isNone(read) || read.value.totalBytes !== totalBytes) {
          ranges.push({ kind: "absent", contentDigest: object.contentDigest })
          continue
        }
        const bytes = read.value.bytes
        remaining -= bytes.byteLength
        ranges.push({
          kind: "bytes",
          contentDigest: object.contentDigest,
          offset: object.offset,
          totalBytes,
          bytesBase64: base64OfBytes(bytes),
        })
      }
      return { ranges, authorize }
    })
  const authorizeComputer = (input: {
    readonly auth: GatewayAuthContext
    readonly request: {
      readonly sourceComputer: { readonly computerId: string }
      readonly targetComputer: { readonly computerId: string }
    }
  }) =>
    Effect.gen(function* () {
      const at = new Date(yield* Clock.currentTimeMillis).toISOString()
      const auth = Option.getOrUndefined(decodeComputerAuth(input.auth))
      const target = yield* local.current()
      if (
        auth === undefined ||
        auth.computerId !== input.request.sourceComputer.computerId ||
        target.computerId !== input.request.targetComputer.computerId ||
        target.computerId === auth.computerId ||
        (auth.expiresAt !== undefined &&
          auth.expiresAt !== null &&
          auth.expiresAt <= at)
      )
        return yield* refuse(
          "A transfer between computers names the authenticated asking computer and this computer.",
        )
      const person = personRef(auth.personId)
      const pair = yield* pairings.getPairedComputerByPairId(
        auth.computerPairId,
      )
      const account =
        pair === null
          ? null
          : yield* identities.getActiveLocalAuthBindingForContext(person)
      if (
        pair === null ||
        pair.status !== "active" ||
        pair.revokedAt !== null ||
        pair.personId !== auth.personId ||
        pair.peer.computerId !== auth.computerId ||
        account === null
      )
        return yield* refuse(
          "Only a current paired computer of an active person is served.",
        )
      return {
        target,
        pairId: pair.pairId,
        person,
        peerComputerId: pair.peer.computerId,
      }
    })
  return {
    readMessageFile: (input: {
      readonly auth: GatewayAuthContext
      readonly request: FleetFactSyncMessageFileRequest
    }) =>
      transfers
        .withPermits(1)(
          Effect.gen(function* () {
            const request = yield* Schema.decodeUnknownEffect(
              FleetFactSyncMessageFileRequestSchema,
              { onExcessProperty: "error" },
            )(input.request)
            const current = yield* authorizeComputer({
              auth: input.auth,
              request,
            })
            const { ranges, authorize } = yield* readMessageFileRanges(
              request,
              current,
            )
            const response = yield* Schema.decodeUnknownEffect(
              FleetFactSyncMessageFileResponseSchema,
              { onExcessProperty: "error" },
            )({
              protocolVersion: FLEET_FACT_SYNC_PROTOCOL_VERSION,
              exchangeId: request.exchangeId,
              sourceComputer: current.target,
              targetComputer: request.sourceComputer,
              entryId: request.entryId,
              objects: ranges,
            })
            const latest = yield* authorizeComputer({
              auth: input.auth,
              request,
            })
            if (
              latest.pairId !== current.pairId ||
              latest.peerComputerId !== current.peerComputerId
            )
              return yield* refuse(
                "The paired computer's authority changed before the file's bytes were released.",
              )
            yield* authorize
            return response
          }),
        )
        .pipe(
          Effect.timeout("30 seconds"),
          Effect.mapError((cause) =>
            cause instanceof FleetBlobPeerExchangeError
              ? cause
              : new FleetBlobPeerExchangeError({
                  code: "content_unavailable",
                  message: "The named file's bytes are unavailable.",
                }),
          ),
        ),
  }
})

export class FleetBlobPeerExchange extends Context.Service<
  FleetBlobPeerExchange,
  Effect.Success<typeof makeFleetBlobPeerExchange>
>()("@outer/distro/FleetBlobPeerExchange") {}

export const fleetBlobPeerExchangeLayer = Layer.effect(
  FleetBlobPeerExchange,
  makeFleetBlobPeerExchange,
)
