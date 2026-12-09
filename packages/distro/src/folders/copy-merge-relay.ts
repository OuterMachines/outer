import { ownerPrincipalRefsEqual } from "@outer/gate/contracts/owner-principal"
import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import {
  COPY_MERGE_COMMAND,
  COPY_MERGE_COMMAND_SCHEMA_VERSION,
  type CopyMergeCommand,
  CopyMergeCommandSchema,
  type CopyMergeResult,
  CopyMergeResultSchema,
} from "@outer/gate/contracts/journal-command-kinds"
import { Context, Data, Effect, Layer, Option, Schema } from "effect"
import {
  asCommandPayload,
  copyMergeCommandId,
} from "#outer/fleet/computer-command-contract"
import {
  JournalCommandRelayError,
  type JournalCommandReceiveInput,
} from "#outer/fleet/journal-command-relay"
import { computerCommandRequestedKind } from "#outer/journal/command-kinds"
import {
  deliverComputerCommands,
  ComputerCommandTargetUnpaired,
  queueComputerCommand,
  readComputerCommandDecision,
} from "#outer/journal/computer-command"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"
import * as Crypto from "@outer/utils/crypto"

export class CopyMergeAskError extends Data.TaggedError("CopyMergeAskError")<{
  readonly message: string
  readonly cause?: unknown
}> {}

type CopyMergeAskInput = Omit<
  CopyMergeCommand,
  "schemaVersion" | "commandId" | "requester" | "holder" | "attempt" | "owner"
> & {
  readonly owner: OwnerPrincipalRef
  readonly holder: string
}

export type CopyMergeDecide = (input: {
  readonly command: CopyMergeCommand
}) => Effect.Effect<CopyMergeResult, CopyMergeAskError>

const deciders = new WeakMap<object, CopyMergeDecide>()

export function offerCopyMergeDecider(
  database: SqliteGatewayDatabaseService,
  decide: CopyMergeDecide,
) {
  return Effect.sync(() => {
    deciders.set(database.db, decide)
  })
}

export function deliverCopyMerges(commandId?: string) {
  return Effect.gen(function* () {
    const pairings = yield* OuterComputerPairingRepository
    return yield* deliverComputerCommands({
      kind: COPY_MERGE_COMMAND,
      ...(commandId === undefined ? {} : { commandId }),
      address: (command) =>
        Effect.gen(function* () {
          const payload = yield* Schema.decodeUnknownEffect(
            CopyMergeCommandSchema,
          )(command.payload, { onExcessProperty: "error" })
          if (
            payload.commandId !== command.commandId ||
            payload.spaceId !== command.target
          )
            return yield* new CopyMergeAskError({
              message: "The queued copy merge changed its committed address.",
            })
          const pair = (yield* pairings.listActivePairedComputers()).find(
            (candidate) =>
              candidate.peer.computerId === payload.holder.computerId,
          )
          if (pair === undefined)
            return yield* new ComputerCommandTargetUnpaired({
              computerId: payload.holder.computerId,
            })
          return {
            owner: payload.owner,
            personId: pair.personId,
            sourceSpaceId: payload.spaceId,
            target: {
              owner: payload.owner,
              computer: payload.holder,
              spaceId: payload.spaceId,
              subject: payload.spaceId,
            },
          }
        }),
    })
  })
}

const makeCopyMergeAsk = Effect.gen(function* () {
  const pairings = yield* OuterComputerPairingRepository
  const local = yield* LocalComputerIdentity
  const context = yield* Effect.context<
    | Effect.Services<ReturnType<typeof queueComputerCommand>>
    | Effect.Services<ReturnType<typeof readComputerCommandDecision>>
    | Effect.Services<ReturnType<typeof deliverCopyMerges>>
    | Crypto.Crypto
  >()
  const decisionOf = (owner: OwnerPrincipalRef, commandId: string) =>
    readComputerCommandDecision({ owner, commandId }).pipe(
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.succeedNone,
          onSome: (value) =>
            Schema.decodeUnknownEffect(CopyMergeResultSchema)(value).pipe(
              Effect.map(Option.some),
            ),
        }),
      ),
    )
  const ask = (input: CopyMergeAskInput) =>
    Effect.gen(function* () {
      const pair = (yield* pairings.listActivePairedComputers()).find(
        (candidate) =>
          candidate.peer.computerId === input.holder &&
          candidate.status === "active" &&
          candidate.revokedAt === null,
      )
      if (pair === undefined)
        return yield* new CopyMergeAskError({
          message: `Computer ${input.holder}, which holds the copy, is not a paired computer this computer can ask.`,
        })
      const address = {
        owner: input.owner,
        spaceId: input.spaceId,
        taskId: input.taskId,
        requester: { computerId: (yield* local.current()).computerId },
        holder: { computerId: input.holder },
        requestedBy: input.requestedBy,
        action: input.action,
        paths: input.paths,
        preview: input.preview,
        options: input.options,
        resolutions: input.resolutions,
      }
      let attempt = 0
      let commandId = yield* copyMergeCommandId({ ...address, attempt })
      for (;;) {
        const earlier = yield* decisionOf(input.owner, commandId)
        if (Option.isNone(earlier)) break
        attempt += 1
        commandId = yield* copyMergeCommandId({ ...address, attempt })
      }
      yield* queueComputerCommand({
        owner: input.owner,
        personId: pair.personId,
        kind: COPY_MERGE_COMMAND,
        commandId,
        target: input.spaceId,
        payload: yield* asCommandPayload(CopyMergeCommandSchema, {
          schemaVersion: COPY_MERGE_COMMAND_SCHEMA_VERSION,
          commandId,
          ...address,
          attempt,
        }),
      })
      yield* deliverCopyMerges(commandId).pipe(
        Effect.catch((cause) =>
          Effect.logInfo(
            "The copy merge stays queued until the computer holding the copy answers.",
            { commandId, holder: input.holder, cause },
          ),
        ),
      )
      return yield* decisionOf(input.owner, commandId)
    }).pipe(
      Effect.provide(context),
      Effect.mapError((cause) =>
        cause instanceof CopyMergeAskError
          ? cause
          : new CopyMergeAskError({
              message:
                "The merge could not be sent to the computer holding the copy.",
              cause,
            }),
      ),
    )
  return {
    ask: (
      input: CopyMergeAskInput,
    ): Effect.Effect<Option.Option<CopyMergeResult>, CopyMergeAskError> =>
      ask(input),
  }
})

export class CopyMergeAsk extends Context.Service<
  CopyMergeAsk,
  Effect.Success<typeof makeCopyMergeAsk>
>()("@outer/distro/CopyMergeAsk") {}

export const copyMergeAskLayer = Layer.effect(CopyMergeAsk, makeCopyMergeAsk)

export function receiveCopyMerge(input: JournalCommandReceiveInput) {
  return Effect.gen(function* () {
    const payload = yield* Schema.decodeUnknownEffect(CopyMergeCommandSchema)(
      input.command.payload,
      { onExcessProperty: "error" },
    )
    if (
      input.sourceEntry.kind !== computerCommandRequestedKind.kind ||
      input.sourceEntry.subject !== payload.commandId ||
      input.command.commandId !== payload.commandId ||
      input.command.target !== payload.spaceId ||
      input.target.subject !== payload.spaceId ||
      input.target.spaceId !== payload.spaceId ||
      payload.requester.computerId !== input.sourceComputer.computerId ||
      !ownerPrincipalRefsEqual(input.sourceOwner, payload.owner) ||
      payload.commandId !== (yield* copyMergeCommandId(payload))
    )
      return yield* new JournalCommandRelayError({
        code: "refused",
        message:
          "The copy merge changed its signed source entry, its Space or its requesting computer.",
      })
    const decide = deciders.get((yield* SqliteGatewayDatabase).db)
    if (decide === undefined)
      return yield* new JournalCommandRelayError({
        message: "This computer cannot merge the copies it holds yet.",
      })
    if (
      (payload.action === "drop" || !payload.preview) &&
      !(yield* input.beginMutation)
    )
      return {
        result: yield* asCommandPayload(CopyMergeResultSchema, {
          kind: "refused",
          code: "failed",
          message:
            "The computer holding this copy stopped before recording the result. Check the copy and its saved versions before asking again.",
        }),
      }
    const result = yield* decide({ command: payload }).pipe(
      Effect.mapError(
        (cause) =>
          new JournalCommandRelayError({
            message: "The computer holding the copy could not decide yet.",
            cause,
          }),
      ),
    )
    return {
      result: yield* asCommandPayload(CopyMergeResultSchema, result),
    }
  }).pipe(
    Effect.mapError((cause) =>
      cause instanceof JournalCommandRelayError
        ? cause
        : new JournalCommandRelayError({
            message: "The computer holding the copy could not decide yet.",
            cause,
          }),
    ),
  )
}
