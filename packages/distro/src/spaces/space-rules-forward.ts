import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import { Context, Data, Effect, Layer, Option, Schema } from "effect"
import {
  SPACE_RULES_CHANGE_COMMAND,
  SpaceRulesChangeCommandSchema,
  SpaceRulesChangeResultSchema,
  type SpaceRulesChangeAuthor,
  type SpaceRulesChangeResult,
  SPACE_RULES_CHANGE_COMMAND_SCHEMA_VERSION,
} from "@outer/gate/contracts/journal-command-kinds"
import {
  asCommandPayload,
  spaceRulesChangeCommandId,
  spaceRulesReplayCommandId,
} from "#outer/fleet/computer-command-contract"
import { JournalCommandConflict } from "#outer/journal/journal-service"
import {
  deliverComputerCommands,
  computerCommandRequested,
  ComputerCommandTargetUnpaired,
  queueComputerCommand,
  readComputerCommandDecision,
} from "#outer/journal/computer-command"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"
import * as Crypto from "@outer/utils/crypto"

export class SpaceRulesForwardError extends Data.TaggedError(
  "SpaceRulesForwardError",
)<{
  readonly message: string
  readonly cause?: unknown
}> {}

export type SpaceRulesForwardInput = {
  readonly spaceId: string
  readonly owner: OwnerPrincipalRef
  readonly holder: string
  readonly author: SpaceRulesChangeAuthor
  readonly text: string
  readonly instructions: { readonly content: string | null } | null
  readonly files: ReadonlyArray<{
    readonly path: string
    readonly content: string | null
  }>
  readonly base: { readonly digest: string | null } | null
  readonly baseVersionId: string
  readonly replayOf?: string
}

export function deliverSpaceRulesChanges(commandId?: string) {
  return Effect.gen(function* () {
    const pairings = yield* OuterComputerPairingRepository
    return yield* deliverComputerCommands({
      kind: SPACE_RULES_CHANGE_COMMAND,
      ...(commandId === undefined ? {} : { commandId }),
      address: (command) =>
        Effect.gen(function* () {
          const payload = yield* Schema.decodeUnknownEffect(
            SpaceRulesChangeCommandSchema,
          )(command.payload, { onExcessProperty: "error" })
          if (
            payload.commandId !== command.commandId ||
            payload.spaceId !== command.target
          )
            return yield* new SpaceRulesForwardError({
              message: "The queued rules change changed its committed address.",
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

const makeSpaceRulesForward = Effect.gen(function* () {
  const pairings = yield* OuterComputerPairingRepository
  const local = yield* LocalComputerIdentity
  const context = yield* Effect.context<
    | Effect.Services<ReturnType<typeof queueComputerCommand>>
    | Effect.Services<ReturnType<typeof readComputerCommandDecision>>
    | Effect.Services<ReturnType<typeof deliverSpaceRulesChanges>>
    | Crypto.Crypto
  >()
  const decisionOf = (owner: OwnerPrincipalRef, commandId: string) =>
    readComputerCommandDecision({ owner, commandId }).pipe(
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.succeedNone,
          onSome: (value) =>
            Schema.decodeUnknownEffect(SpaceRulesChangeResultSchema)(
              value,
            ).pipe(Effect.map(Option.some)),
        }),
      ),
    )
  const addressOf = (input: SpaceRulesForwardInput) =>
    Effect.map(local.current(), (computer) => ({
      spaceId: input.spaceId,
      owner: input.owner,
      requester: { computerId: computer.computerId },
      holder: { computerId: input.holder },
      author: input.author,
      text: input.text,
      instructions: input.instructions,
      files: input.files,
      base: input.base,
      baseVersionId: input.baseVersionId,
      replayOf: input.replayOf ?? null,
    }))
  const replayed = (input: {
    readonly spaceId: string
    readonly owner: OwnerPrincipalRef
    readonly replayOf: string
  }) =>
    Effect.gen(function* () {
      const requester = { computerId: (yield* local.current()).computerId }
      for (let attempt = 0; ; attempt += 1) {
        const commandId = yield* spaceRulesReplayCommandId({
          ...input,
          requester,
          attempt,
        })
        const decision = yield* decisionOf(input.owner, commandId)
        if (Option.isSome(decision) && decision.value.kind === "committed")
          return true
        if (
          Option.isNone(decision) &&
          !(yield* computerCommandRequested({ owner: input.owner, commandId }))
        )
          return false
      }
    }).pipe(
      Effect.provide(context),
      Effect.mapError(
        (cause) =>
          new SpaceRulesForwardError({
            message:
              "Whether this computer already replayed a set-aside change could not be read.",
            cause,
          }),
      ),
    )
  const forward = (input: SpaceRulesForwardInput) =>
    Effect.gen(function* () {
      const pair = (yield* pairings.listActivePairedComputers()).find(
        (candidate) =>
          candidate.peer.computerId === input.holder &&
          candidate.status === "active" &&
          candidate.revokedAt === null,
      )
      if (pair === undefined)
        return yield* new SpaceRulesForwardError({
          message: `Computer ${input.holder}, which holds the Space's rules, is not a paired computer this computer can ask.`,
        })
      const address = yield* addressOf(input)
      const queue = (commandId: string, attempt: number) =>
        Effect.gen(function* () {
          yield* queueComputerCommand({
            owner: input.owner,
            personId: pair.personId,
            kind: SPACE_RULES_CHANGE_COMMAND,
            commandId,
            target: input.spaceId,
            payload: yield* asCommandPayload(SpaceRulesChangeCommandSchema, {
              schemaVersion: SPACE_RULES_CHANGE_COMMAND_SCHEMA_VERSION,
              commandId,
              ...address,
              attempt,
            }),
          })
          return true
        }).pipe(
          Effect.catchIf(
            (error) => error.cause instanceof JournalCommandConflict,
            () => Effect.succeed(false),
          ),
        )
      let attempt = 0
      let commandId = yield* spaceRulesChangeCommandId({ ...address, attempt })
      for (;;) {
        const earlier = yield* decisionOf(input.owner, commandId)
        if (Option.isSome(earlier) && earlier.value.kind === "committed")
          return earlier
        if (Option.isNone(earlier) && (yield* queue(commandId, attempt))) break
        attempt += 1
        commandId = yield* spaceRulesChangeCommandId({ ...address, attempt })
      }
      yield* deliverSpaceRulesChanges(commandId).pipe(
        Effect.catch((cause) =>
          Effect.logInfo(
            "The rules change stays queued until the computer holding the Space's rules answers.",
            { commandId, holder: input.holder, cause },
          ),
        ),
      )
      return yield* decisionOf(input.owner, commandId)
    }).pipe(
      Effect.provide(context),
      Effect.mapError((cause) =>
        cause instanceof SpaceRulesForwardError
          ? cause
          : new SpaceRulesForwardError({
              message:
                "The rules change could not be sent to the computer holding the Space's rules.",
              cause,
            }),
      ),
    )
  return {
    forward: (
      input: SpaceRulesForwardInput,
    ): Effect.Effect<
      Option.Option<SpaceRulesChangeResult>,
      SpaceRulesForwardError
    > => forward(input),
    replayed,
  }
})

export class SpaceRulesForward extends Context.Service<
  SpaceRulesForward,
  Effect.Success<typeof makeSpaceRulesForward>
>()("@outer/distro/SpaceRulesForward") {}

export const spaceRulesForwardLayer = Layer.effect(
  SpaceRulesForward,
  makeSpaceRulesForward,
)
