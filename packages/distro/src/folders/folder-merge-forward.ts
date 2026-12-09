import { ownerPrincipalRefsEqual } from "@outer/gate/contracts/owner-principal"
import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import {
  FOLDER_MERGE_COMMAND,
  FOLDER_MERGE_COMMAND_SCHEMA_VERSION,
  type FolderMergeCommand,
  FolderMergeCommandSchema,
  type FolderMergeResult,
  FolderMergeResultSchema,
} from "@outer/gate/contracts/journal-command-kinds"
import { Context, Data, Effect, Layer, Option, Schema } from "effect"
import {
  asCommandPayload,
  folderMergeCommandId,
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
import { outboxCommandError } from "#outer/journal/command-outbox"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"
import * as Crypto from "@outer/utils/crypto"

export class FolderMergeForwardError extends Data.TaggedError(
  "FolderMergeForwardError",
)<{
  readonly message: string
  readonly cause?: unknown
}> {}

type FolderMergeForwardInput = Omit<
  FolderMergeCommand,
  "schemaVersion" | "commandId" | "requester" | "holder" | "attempt"
> & {
  readonly owner: OwnerPrincipalRef
  readonly holder: string
}

export type FolderMergeDecide = (input: {
  readonly command: FolderMergeCommand
  readonly pairId: string | null
}) => Effect.Effect<FolderMergeResult, FolderMergeForwardError>

const UPDATE_ASKED = /Update Outer on [^:]+: [^.]+\./u

const deciders = new WeakMap<object, FolderMergeDecide>()

export function offerFolderMergeDecider(
  database: SqliteGatewayDatabaseService,
  decide: FolderMergeDecide,
) {
  return Effect.sync(() => {
    deciders.set(database.db, decide)
  })
}

export function deliverFolderMerges(commandId?: string) {
  return Effect.gen(function* () {
    const pairings = yield* OuterComputerPairingRepository
    return yield* deliverComputerCommands({
      kind: FOLDER_MERGE_COMMAND,
      ...(commandId === undefined ? {} : { commandId }),
      address: (command) =>
        Effect.gen(function* () {
          const payload = yield* Schema.decodeUnknownEffect(
            FolderMergeCommandSchema,
          )(command.payload, { onExcessProperty: "error" })
          if (
            payload.commandId !== command.commandId ||
            payload.spaceId !== command.target
          )
            return yield* new FolderMergeForwardError({
              message: "The queued merge changed its committed address.",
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

const makeFolderMergeForward = Effect.gen(function* () {
  const pairings = yield* OuterComputerPairingRepository
  const local = yield* LocalComputerIdentity
  const context = yield* Effect.context<
    | Effect.Services<ReturnType<typeof queueComputerCommand>>
    | Effect.Services<ReturnType<typeof readComputerCommandDecision>>
    | Effect.Services<ReturnType<typeof deliverFolderMerges>>
    | Crypto.Crypto
  >()
  const decisionOf = (owner: OwnerPrincipalRef, commandId: string) =>
    readComputerCommandDecision({ owner, commandId }).pipe(
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.succeedNone,
          onSome: (value) =>
            Schema.decodeUnknownEffect(FolderMergeResultSchema)(value).pipe(
              Effect.map(Option.some),
            ),
        }),
      ),
    )
  const forward = (input: FolderMergeForwardInput) =>
    Effect.gen(function* () {
      const pair = (yield* pairings.listActivePairedComputers()).find(
        (candidate) =>
          candidate.peer.computerId === input.holder &&
          candidate.status === "active" &&
          candidate.revokedAt === null,
      )
      if (pair === undefined)
        return yield* new FolderMergeForwardError({
          message: `Computer ${input.holder}, which holds the folder, is not a paired computer this computer can ask.`,
        })
      const address = {
        owner: input.owner,
        spaceId: input.spaceId,
        taskId: input.taskId,
        requester: { computerId: (yield* local.current()).computerId },
        holder: { computerId: input.holder },
        changes: input.changes,
        preview: input.preview,
        options: input.options,
        resolutions: input.resolutions,
      }
      let attempt = 0
      let commandId = yield* folderMergeCommandId({ ...address, attempt })
      for (;;) {
        const earlier = yield* decisionOf(input.owner, commandId)
        if (Option.isNone(earlier)) break
        if (earlier.value.kind === "merged")
          return { decision: earlier, update: null }
        attempt += 1
        commandId = yield* folderMergeCommandId({ ...address, attempt })
      }
      yield* queueComputerCommand({
        owner: input.owner,
        personId: pair.personId,
        kind: FOLDER_MERGE_COMMAND,
        commandId,
        target: input.spaceId,
        payload: yield* asCommandPayload(FolderMergeCommandSchema, {
          schemaVersion: FOLDER_MERGE_COMMAND_SCHEMA_VERSION,
          commandId,
          ...address,
          attempt,
        }),
      })
      yield* deliverFolderMerges(commandId).pipe(
        Effect.catch((cause) =>
          Effect.logInfo(
            "The merge stays queued until the computer holding the folder answers.",
            { commandId, holder: input.holder, cause },
          ),
        ),
      )
      const decision = yield* decisionOf(input.owner, commandId)
      const held = yield* outboxCommandError(
        yield* SqliteGatewayDatabase,
        commandId,
      )
      return {
        decision,
        update: UPDATE_ASKED.exec(held ?? "")?.[0] ?? null,
      }
    }).pipe(
      Effect.provide(context),
      Effect.mapError((cause) =>
        cause instanceof FolderMergeForwardError
          ? cause
          : new FolderMergeForwardError({
              message:
                "The merge could not be sent to the computer holding the folder.",
              cause,
            }),
      ),
    )
  return {
    forward: (
      input: FolderMergeForwardInput,
    ): Effect.Effect<
      {
        readonly decision: Option.Option<FolderMergeResult>
        readonly update: string | null
      },
      FolderMergeForwardError
    > => forward(input),
  }
})

export class FolderMergeForward extends Context.Service<
  FolderMergeForward,
  Effect.Success<typeof makeFolderMergeForward>
>()("@outer/distro/FolderMergeForward") {}

export const folderMergeForwardLayer = Layer.effect(
  FolderMergeForward,
  makeFolderMergeForward,
)

export function receiveFolderMerge(input: JournalCommandReceiveInput) {
  return Effect.gen(function* () {
    const payload = yield* Schema.decodeUnknownEffect(FolderMergeCommandSchema)(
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
      payload.holder.computerId !== input.target.computer.computerId ||
      !ownerPrincipalRefsEqual(input.sourceOwner, payload.owner) ||
      payload.commandId !== (yield* folderMergeCommandId(payload))
    )
      return yield* new JournalCommandRelayError({
        code: "refused",
        message:
          "The merge changed its signed source entry, its Space or its requesting computer.",
      })
    const decide = deciders.get((yield* SqliteGatewayDatabase).db)
    if (decide === undefined)
      return yield* new JournalCommandRelayError({
        message: "This computer cannot decide merges into its folders yet.",
      })
    const result = yield* decide({
      command: payload,
      pairId: input.transport?.pairId ?? null,
    }).pipe(
      Effect.mapError(
        (cause) =>
          new JournalCommandRelayError({
            message: "The computer holding the folder could not decide yet.",
            cause,
          }),
      ),
    )
    return {
      result: yield* asCommandPayload(FolderMergeResultSchema, result),
    }
  }).pipe(
    Effect.mapError((cause) =>
      cause instanceof JournalCommandRelayError
        ? cause
        : new JournalCommandRelayError({
            message: "The computer holding the folder could not decide yet.",
            cause,
          }),
    ),
  )
}
