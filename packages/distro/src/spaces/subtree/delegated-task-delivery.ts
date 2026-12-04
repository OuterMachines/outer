import { decodeJournalEntryHeader } from "#outer/journal/entry"
import { Effect, Option, Schema } from "effect"
import { ConversationReader } from "#outer/conversation/conversation-reader"
import { durableIdentityDigest } from "#outer/crypto/hash"
import { JournalCommandRelay } from "#outer/fleet/journal-command-relay"
import { dispatchOutbox } from "#outer/journal/command-outbox"
import { Journal } from "#outer/journal/journal"
import { acknowledgeTaskCommand } from "#outer/journal/task-command-delivery"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { SpaceRepository } from "#outer/spaces/space-repository"
import {
  DELEGATED_TASK_COMMAND,
  DelegatedTaskCommandSchema,
  DelegatedTaskResultSchema,
} from "@outer/gate/contracts/journal-command-kinds"
import {
  delegatedRootIds,
  resolveDelegationRoute,
} from "#outer/spaces/subtree/delegated-task-command"
import { admitReleasedTaskReturn } from "#outer/task/core/return-delivery"
import { TaskQueryService } from "#outer/task/queries/service"

export function deliverDelegatedTask(commandId?: string) {
  return Effect.gen(function* () {
    const queries = yield* TaskQueryService
    const journal = yield* Journal
    const conversations = yield* ConversationReader
    const spaceRepository = yield* SpaceRepository
    const localComputer = yield* LocalComputerIdentity
    const relay = yield* JournalCommandRelay
    return yield* dispatchOutbox({
      kind: DELEGATED_TASK_COMMAND,
      ...(commandId === undefined ? {} : { commandId }),
      deliver: (command, delivery) =>
        Effect.gen(function* () {
          const payload = yield* Schema.decodeUnknownEffect(
            DelegatedTaskCommandSchema,
          )(command.payload, { onExcessProperty: "error" })
          if (
            payload.commandId !== command.commandId ||
            payload.source.taskId !== command.sourceTaskId ||
            payload.targetSpaceId !== command.target
          )
            return yield* Effect.fail(
              new Error("The queued delegation changed its committed address."),
            )
          const route = yield* resolveDelegationRoute(payload.targetSpaceId)
          const computer = yield* localComputer.current()
          const target = {
            owner:
              route.kind === "remote"
                ? route.owner
                : yield* spaceRepository.loadSpaceOwner(payload.targetSpaceId),
            computer: route.kind === "remote" ? route.computer : computer,
            spaceId: payload.targetSpaceId,
            subject: payload.targetSpaceId,
          }
          const delivered =
            route.kind === "local"
              ? yield* relay.receiveLocal({
                  command,
                  sourceOwner: payload.author,
                  target,
                })
              : !delivery.triedBefore
                ? yield* relay.deliver({
                    command,
                    sourceOwner: payload.author,
                    sourceSpaceId: payload.source.spaceId,
                    target,
                  })
                : yield* relay
                    .deliver({
                      command: { ...command, payload: {} },
                      phase: "inspect",
                      sourceOwner: payload.author,
                      sourceSpaceId: payload.source.spaceId,
                      target,
                    })
                    .pipe(
                      Effect.catchIf(
                        (error) => error.code !== "identity_conflict",
                        () =>
                          relay.deliver({
                            command,
                            sourceOwner: payload.author,
                            sourceSpaceId: payload.source.spaceId,
                            target,
                          }),
                      ),
                    )
          const outcome = {
            payload,
            outcomeEntryId: delivered.entryId,
            result: yield* Schema.decodeUnknownEffect(
              DelegatedTaskResultSchema,
            )(delivered.result),
          }
          const source = yield* queries.getTask(payload.source.taskId)
          if (Option.isNone(source))
            return yield* Effect.fail(
              new Error("The delegating Task is unavailable."),
            )
          const refusal = outcome.result
          if (refusal.kind === "refused") {
            const summary = `Space ${outcome.payload.targetSpaceId} refused the delegated Task (${refusal.code}): ${refusal.message}`
            const recordedAt = (yield* decodeJournalEntryHeader(
              delivered.outcomeEntry,
            )).authoredAt
            const contentKey = yield* durableIdentityDigest(
              "outer.delegation-refusal.v1",
              [summary],
            )
            const rootIds = yield* delegatedRootIds({
              commandId: payload.commandId,
              trees: payload.trees,
            })
            yield* Effect.forEach(
              rootIds.filter((rootId) =>
                source.value.dependsOn.some(
                  (dependency) => dependency.taskId === rootId,
                ),
              ),
              (rootId) =>
                admitReleasedTaskReturn(
                  {
                    commandId:
                      rootId === payload.taskId
                        ? `return:${outcome.outcomeEntryId}`
                        : `return:${outcome.outcomeEntryId}:${rootId}`,
                    kind: "task.return",
                    sourceTaskId: rootId,
                    sourceEntryId: outcome.outcomeEntryId,
                    target: source.value.taskId,
                    payload: {},
                  },
                  {
                    sourceTaskId: rootId,
                    sourceRootRef: {
                      kind: "task",
                      taskId: rootId,
                    },
                    sourceEntryId: outcome.outcomeEntryId,
                    sourceResultRef: rootId,
                    returnTo: {
                      taskId: source.value.taskId,
                      rootRef: source.value.rootRef,
                    },
                    settlement: {
                      lifecycle: "terminal",
                      terminalOutcome: {
                        kind: "failed",
                        summary,
                        recordedAt,
                        evidenceRefs: [],
                      },
                      continuation: null,
                      evidenceRefs: [],
                      resourceUsage: {
                        measurements: [],
                        debitRefs: [],
                        evidenceRefs: [],
                      },
                      sequence: 1,
                      recordedAt,
                      entryRef: outcome.outcomeEntryId,
                    },
                    contentKey,
                    refusal: {
                      code: refusal.code,
                      message: refusal.message,
                    },
                    body: summary,
                  },
                ),
              { discard: true },
            )
          }
          return outcome
        }),
      recordOutcome: (command, outcome) =>
        Effect.gen(function* () {
          const source = yield* queries.getTask(outcome.payload.source.taskId)
          if (Option.isNone(source))
            return yield* Effect.fail(
              new Error("The delegating Task is unavailable."),
            )
          const place = yield* conversations.placeOfTask(source.value.taskId)
          yield* acknowledgeTaskCommand({
            journal,
            place,
            taskId: source.value.taskId,
            personId: source.value.identity.personId,
            command,
            outcomeEntryId: outcome.outcomeEntryId,
          })
          return yield* Effect.void
        }),
    })
  })
}
