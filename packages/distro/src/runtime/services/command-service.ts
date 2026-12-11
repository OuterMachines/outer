import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { eq } from "drizzle-orm"
import { taskRows } from "#outer/execution-core/task-row-schema"
import { readRulesSpace } from "#outer/spaces/space-rules-read"
import { personRef } from "@outer/gate/contracts/context-identity"
import { taskExecutionIdentity } from "#outer/roots/runtime-identity"
import {
  type CommandExecuteInput,
  CommandExecuteInputSchema,
  CommandExecutionService,
  type CommandListInput,
  CommandListInputSchema,
  CommandRegistryService,
  type GatewayCommandDefinition,
  GatewayCommandDefinitionSchema,
  type GatewayCommandInfo,
  GatewayEventBus,
  RuntimeCommandService,
  type RuntimeCommandServiceApi,
  RuntimeRpcAppsIngressEnqueueParamsSchema,
  RuntimeRpcChannelsInboundSubmitParamsSchema,
  RuntimeRpcChannelsRegisterParamsSchema,
  RuntimeRpcChannelsUnregisterParamsSchema,
  RuntimeRpcTurnsSubmitParamsSchema,
  RuntimeRpcWorkspaceDescribeParamsSchema,
  RuntimeRpcWorkspaceGrantsCreateParamsSchema,
  RuntimeRpcWorkspaceGrantsRevokeParamsSchema,
  GatewayRequestAuth,
  UserRuntimeService,
  UsersAuthService,
} from "@outer/gate"
import type { GatewayUnknownValue } from "@outer/gate/contracts/common"
import { SpaceFolderError } from "@outer/gate/contracts/space-folders"
import {
  WorkspaceAuthorityService,
  WorkspaceReflectionService,
} from "@outer/services/workspace"
import { Deferred, Effect, Exit, Layer, Option, Schema } from "effect"
import {
  listAddressedInteractions,
  readAddressedInteraction,
} from "#outer/runtime/interaction-read-authority"
import { listPersonAddressedBlockers } from "#outer/runtime/person-addressed-blocker"
import { resolvePersonalInteractionDelivery } from "#outer/runtime/personal-attention"
import { RuntimeRpcInteractionsReadParamsSchema } from "@outer/gate/contracts/runtime-rpc"
import { currentActiveGatewayPluginRuntimeSourcesRevision } from "#outer/plugins/source-revision"
import {
  capturedServices,
  type ServiceOperations,
} from "#outer/effect/captured-services"
import { nowIso } from "#outer/shared/time"
import { anySpaceProjectionRevision } from "#outer/spaces/services/space-projection-cache"
import { rootForRuntimeIdentity } from "#outer/roots/runtime-identity"
import { spaceIdOrMain } from "#outer/spaces/designations"
import { submitChannelInbound } from "#outer/ingress/channel-inbound"
import {
  registerChannel,
  unregisterChannel,
} from "#outer/runtime/channel-connection"
import { TurnIntake, turnChoices } from "#outer/task/ingress/turn-intake"
import { sentByPerson } from "#outer/conversation/typed-by-person"
import {
  type TaskInteractionRequestRecord,
  TaskInteractionService,
} from "#outer/task/ingress/interaction-delivery"
import { submitInteractionReply } from "#outer/task/ingress/interaction-reply"
import {
  callerAppConnection,
  ChannelReplyRefused,
  channelSentRequest,
  replyFromChannel,
} from "#outer/runtime/channel-interaction-reply"
import { TaskQueryService } from "#outer/task/queries/service"
import { createRuntimeEvent } from "#outer/runtime/events"

import { payloadRecord, payloadString } from "#outer/runtime/payload"
import { submitAuthenticatedAppIngress } from "#outer/runtime/services/app-ingress-command"
import { assertRuntimeCommandAppAccess } from "#outer/runtime/services/command-access"
import {
  CommandExecutionRegistry,
  CommandProviderRegistry,
  type CommandProviderRegistryApi,
  CommandSurfaceProjectionService,
} from "#outer/runtime/services/command-contribution-service"
import {
  commandActsBySpaceId,
  resolveCommandSpace,
  threadHasConversationHistory,
} from "#outer/runtime/services/command-runtime-context"
import {
  resolveRuntimeIngressPrincipal,
  runtimeIngressConnection,
} from "#outer/runtime/services/external-ingress-principal"

const COMMAND_PROVIDER_CACHE_TTL_MS = 15_000

function payloadNestedString(
  payload: GatewayUnknownValue,
  parent: string,
  field: string,
): string {
  return payloadString(payloadRecord(payload)[parent], field)
}

function interactionPayloadThreadId(payload: GatewayUnknownValue): string {
  return (
    payloadString(payload, "threadId") ||
    payloadString(payload, "threadID") ||
    payloadNestedString(payload, "metadata", "threadId") ||
    payloadNestedString(payload, "metadata", "threadID") ||
    payloadNestedString(payload, "delivery", "threadId") ||
    payloadNestedString(payload, "delivery", "threadID")
  )
}

function interactionPayloadRunId(payload: GatewayUnknownValue): string {
  return (
    payloadString(payload, "runId") ||
    payloadNestedString(payload, "metadata", "runId") ||
    payloadNestedString(payload, "delivery", "runId")
  )
}

function interactionPayloadTaskId(payload: GatewayUnknownValue): string {
  return (
    payloadString(payload, "taskId") ||
    payloadNestedString(payload, "scope", "taskId") ||
    payloadNestedString(payload, "metadata", "taskId") ||
    payloadNestedString(payload, "delivery", "taskId")
  )
}

function interactionPayloadAttemptId(payload: GatewayUnknownValue): string {
  return (
    payloadString(payload, "attemptId") ||
    payloadNestedString(payload, "scope", "attemptId") ||
    payloadNestedString(payload, "metadata", "attemptId") ||
    payloadNestedString(payload, "delivery", "attemptId")
  )
}

function currentUserThread(input: {
  readonly personId: string
  readonly threadId?: string | null
}) {
  return Effect.gen(function* () {
    const threadId = input.threadId?.trim()
    if (!threadId) return null
    return yield* rootForRuntimeIdentity({
      rootId: threadId,
      personId: input.personId,
    })
  })
}

function resolveWorkspaceCommandContext(input: {
  readonly action: string
  readonly personId: string
  readonly threadId?: string | null
  readonly spaceSlug?: string | null
  readonly runId?: string | null
}) {
  return Effect.gen(function* () {
    const thread = yield* currentUserThread({
      personId: input.personId,
      threadId: input.threadId,
    })
    if (input.threadId && !thread) {
      return yield* Effect.fail(
        new Error("Workspace command thread was not found."),
      )
    }
    const spaceId = thread
      ? (yield* taskExecutionIdentity(thread.root.rootId)).spaceId
      : yield* spaceIdOrMain(input.personId, input.spaceSlug)
    yield* assertRuntimeCommandAppAccess({
      action: input.action,
      spaceSlug: (yield* readRulesSpace(yield* SqliteGatewayDatabase, spaceId))
        .slug,
    })
    return {
      thread,
      personId: input.personId,
      spaceId,
      threadId: thread?.root.rootId ?? input.threadId ?? null,
      runId: input.runId ?? null,
    }
  })
}

function commandSupportsSurface(
  command: GatewayCommandInfo,
  surface: CommandListInput["surface"] | undefined,
): boolean {
  if (!surface) return true
  return command.surfaces.includes(surface)
}

type CommandProviderCacheEntry = {
  readonly projectionRevision: number
  readonly runtimeSourceRevision: number
  readonly createdAtMs: number
  readonly expiresAtMs: number
  readonly commands: ReadonlyArray<GatewayCommandDefinition>
}

type CommandProviderInflightEntry = {
  readonly projectionRevision: number
  readonly runtimeSourceRevision: number
  readonly deferred: Deferred.Deferred<
    ReadonlyArray<GatewayCommandDefinition>,
    unknown
  >
}

function commandProviderCacheKey(input: {
  readonly personId: string
  readonly spaceSlug: string
}): string {
  return [
    process.env.OUTER_GATEWAY_SQLITE_PATH?.trim() ?? "",
    input.personId,
    input.spaceSlug.trim().toLowerCase(),
  ].join("\0")
}

function uniqueCommandInfos(
  commands: ReadonlyArray<GatewayCommandInfo>,
): ReadonlyArray<GatewayCommandInfo> {
  const seen = new Set<string>()
  return commands.filter((command) => {
    if (seen.has(command.name)) return false
    seen.add(command.name)
    return true
  })
}

export const outerCommandRegistryServiceLayer = Layer.effect(
  CommandRegistryService,
  Effect.gen(function* () {
    const providerCommandCache = new Map<string, CommandProviderCacheEntry>()
    const providerCommandInflight = new Map<
      string,
      CommandProviderInflightEntry
    >()

    const listProviderCommands = (input: {
      readonly providerRegistry: CommandProviderRegistryApi
      readonly personId: string
      readonly spaceSlug: string
    }) =>
      Effect.gen(function* () {
        const key = commandProviderCacheKey(input)
        const projectionRevision = anySpaceProjectionRevision()
        const runtimeSourceRevision =
          yield* currentActiveGatewayPluginRuntimeSourcesRevision()
        const now = Date.now()
        const cached = providerCommandCache.get(key)
        if (
          cached &&
          cached.projectionRevision === projectionRevision &&
          cached.runtimeSourceRevision === runtimeSourceRevision &&
          cached.expiresAtMs > now
        ) {
          return cached.commands
        }

        const inFlight = providerCommandInflight.get(key)
        if (
          inFlight &&
          inFlight.projectionRevision === projectionRevision &&
          inFlight.runtimeSourceRevision === runtimeSourceRevision
        ) {
          return yield* Deferred.await(inFlight.deferred)
        }

        const deferred = yield* Deferred.make<
          ReadonlyArray<GatewayCommandDefinition>,
          unknown
        >()
        providerCommandInflight.set(key, {
          projectionRevision,
          runtimeSourceRevision,
          deferred,
        })
        const exit = yield* Effect.uninterruptible(
          Effect.gen(function* () {
            const exit = yield* Effect.exit(
              input.providerRegistry.list({
                personId: input.personId,
                spaceSlug: input.spaceSlug,
              }),
            )
            if (providerCommandInflight.get(key)?.deferred === deferred) {
              providerCommandInflight.delete(key)
            }
            if (
              Exit.isSuccess(exit) &&
              anySpaceProjectionRevision() === projectionRevision &&
              (yield* currentActiveGatewayPluginRuntimeSourcesRevision()) ===
                runtimeSourceRevision
            ) {
              const createdAtMs = Date.now()
              if (providerCommandCache.size >= 512) {
                for (const [cachedKey, entry] of providerCommandCache) {
                  if (entry.expiresAtMs <= createdAtMs)
                    providerCommandCache.delete(cachedKey)
                }
                while (providerCommandCache.size >= 512) {
                  const oldest = providerCommandCache.keys().next().value
                  if (oldest === undefined) break
                  providerCommandCache.delete(oldest)
                }
              }
              providerCommandCache.set(key, {
                projectionRevision,
                runtimeSourceRevision,
                createdAtMs,
                expiresAtMs: createdAtMs + COMMAND_PROVIDER_CACHE_TTL_MS,
                commands: exit.value,
              })
            }
            yield* Deferred.done(deferred, exit)
            return exit
          }),
        )
        if (Exit.isSuccess(exit)) return exit.value
        return yield* Effect.failCause(exit.cause)
      })

    const list = (rawInput: CommandListInput) =>
      Effect.gen(function* () {
        const providerRegistry = yield* CommandProviderRegistry
        const projection = yield* CommandSurfaceProjectionService
        const input = yield* Schema.decodeUnknownEffect(CommandListInputSchema)(
          rawInput,
        )
        const auth = yield* UsersAuthService
        const personId = yield* auth.currentPersonId()
        const requestedThread = input.threadId
          ? yield* currentUserThread({
              personId,
              threadId: input.threadId,
            })
          : null
        if (input.threadId && !requestedThread) {
          return yield* Effect.fail(
            new Error("Command root Task/thread was not found."),
          )
        }
        const space = yield* resolveCommandSpace({
          personId,
          requestedThread,
          spaceId: input.spaceId,
          spaceSlug: input.spaceSlug,
        })
        const spaceSlug = space.spaceSlug
        yield* assertRuntimeCommandAppAccess({
          action: "commands.list",
          spaceSlug,
        })
        const commands = (yield* listProviderCommands({
          providerRegistry,
          personId,
          spaceSlug,
        })).filter((command) => space.own || commandActsBySpaceId(command))
        const hasTranscriptHistory = requestedThread
          ? yield* threadHasConversationHistory({
              rootId: requestedThread.root.rootId,
              personId,
            })
          : false
        const filteredCommands = yield* projection.project({
          commands,
          surface: input.surface,
          hasThread: requestedThread !== null,
          hasTranscriptHistory,
        })
        return {
          spaceSlug,
          commands: uniqueCommandInfos(filteredCommands),
        }
      })
    const services =
      yield* capturedServices<Effect.Services<ReturnType<typeof list>>>()
    return CommandRegistryService.of({
      list: (input) => list(input).pipe(Effect.provide(services)),
    })
  }),
)

export const outerCommandExecutionServiceLayer = Layer.effect(
  CommandExecutionService,
  Effect.gen(function* () {
    const serviceScope = yield* Effect.scope

    const execute = (rawInput: CommandExecuteInput) =>
      Effect.gen(function* () {
        const executionRegistry = yield* CommandExecutionRegistry
        const input = yield* Schema.decodeUnknownEffect(
          CommandExecuteInputSchema,
        )(rawInput)
        const auth = yield* UsersAuthService
        const personId = yield* auth.currentPersonId()
        const registry = yield* CommandRegistryService
        const requestedThread = input.threadId
          ? yield* currentUserThread({
              personId,
              threadId: input.threadId,
            })
          : null
        if (input.threadId && !requestedThread) {
          return yield* Effect.fail(
            new Error("Command root Task/thread was not found."),
          )
        }
        const space = yield* resolveCommandSpace({
          personId,
          requestedThread,
          spaceId: input.spaceId,
          spaceSlug: input.spaceSlug,
        })
        const spaceSlug = space.spaceSlug
        yield* assertRuntimeCommandAppAccess({
          action: "commands.execute",
          spaceSlug,
        })
        const listResult = yield* registry.list({
          ...input,
          spaceSlug,
          ...(space.spaceId === null ? {} : { spaceId: space.spaceId }),
        })
        const commandName = input.command.trim()
        const command = listResult.commands.find(
          (entry) => entry.name === commandName,
        )
        if (!command) {
          return yield* Effect.fail(
            new Error(`Unknown command "${commandName}".`),
          )
        }
        if (!commandSupportsSurface(command, input.surface)) {
          return yield* Effect.fail(
            new Error(`Command "${commandName}" is not available here.`),
          )
        }
        const commandDefinition = yield* Schema.decodeUnknownEffect(
          GatewayCommandDefinitionSchema,
        )(command)
        if (commandDefinition.entrypoint.kind === "view") {
          return yield* Effect.fail(
            new Error(
              `Command "${commandName}" must be opened through its view provider.`,
            ),
          )
        }
        const handler = yield* executionRegistry.get(
          commandDefinition.entrypoint.actionType,
        )
        const result = yield* handler.execute({
          command: commandDefinition,
          input,
          personId,
          spaceSlug,
          spaceId: space.spaceId,
          requestedThread,
          serviceScope,
        })
        return result
      })
    const services =
      yield* capturedServices<Effect.Services<ReturnType<typeof execute>>>()
    return CommandExecutionService.of({
      execute: (input) => execute(input).pipe(Effect.provide(services)),
    })
  }),
)

const runtimeCommandOperations = {
  execute: ({ action, payload }) =>
    Effect.gen(function* () {
      const eventBus = yield* GatewayEventBus
      const auth = yield* UsersAuthService
      const personId = yield* auth.currentPersonId()
      if (action === "runtime.status.get") {
        const userRuntime = yield* UserRuntimeService
        const status = yield* userRuntime.get(personId)
        return {
          personId,
          runtimeInstanceId: status?.runtimeInstanceId ?? null,
          ready: status?.ready ?? false,
          lifecycleState: status?.lifecycleState ?? "stopped",
          heartbeatAt: status?.heartbeatAt ?? null,
          startedAt: status?.startedAt ?? null,
          stoppedAt: status?.stoppedAt ?? null,
          updatedAt: status?.updatedAt ?? null,
          refreshReason: status?.refreshReason ?? null,
          stopReason: status?.stopReason ?? null,
          socketConnectionId: status?.socketConnectionId ?? null,
          socketClientKind: status?.socketClientKind ?? null,
          socketConnectedAt: status?.socketConnectedAt ?? null,
          socketDisconnectedAt: status?.socketDisconnectedAt ?? null,
          restartCount: status?.restartCount ?? 0,
          restartAfterAt: status?.restartAfterAt ?? null,
          lastError: status?.lastError ?? null,
        }
      }

      yield* assertRuntimeCommandAppAccess({ action })

      if (action === "commands.list") {
        const input = yield* Schema.decodeUnknownEffect(CommandListInputSchema)(
          payload ?? {},
        )
        const registry = yield* CommandRegistryService
        return yield* registry.list(input)
      }

      if (action === "commands.execute") {
        const input = yield* Schema.decodeUnknownEffect(
          CommandExecuteInputSchema,
        )(payload ?? {})
        const execution = yield* CommandExecutionService
        return yield* execution.execute(input)
      }

      if (action === "workspace.describe") {
        const input = yield* Schema.decodeUnknownEffect(
          RuntimeRpcWorkspaceDescribeParamsSchema,
        )(payload ?? {})
        const context = yield* resolveWorkspaceCommandContext({
          action,
          personId,
          threadId: input.threadId,
          spaceSlug: input.spaceSlug,
          runId: input.runId,
        })
        const reflection = yield* WorkspaceReflectionService
        return yield* reflection.describeSession({
          personId,
          spaceId: context.spaceId,
          threadId: context.threadId,
          runId: context.runId,
        })
      }

      if (action === "workspace.grants.create") {
        yield* Schema.decodeUnknownEffect(
          RuntimeRpcWorkspaceGrantsCreateParamsSchema,
        )(payload ?? {})
        return yield* Effect.fail(
          new SpaceFolderError({
            code: "unregistered_workspace_refused",
            message:
              "Arbitrary host-path workspace grants are retired. Register a materializable file-tree Folder in the Space, then bind that Folder to the Task.",
          }),
        )
      }

      if (action === "workspace.grants.revoke") {
        const input = yield* Schema.decodeUnknownEffect(
          RuntimeRpcWorkspaceGrantsRevokeParamsSchema,
        )(payload ?? {})
        const context = yield* resolveWorkspaceCommandContext({
          action,
          personId,
          threadId: input.threadId,
          spaceSlug: input.spaceSlug,
          runId: input.runId,
        })
        const workspace = yield* WorkspaceAuthorityService
        const ownedGrants = yield* workspace.listGrants({
          personId,
          spaceId: context.spaceId,
        })
        if (!ownedGrants.some((candidate) => candidate.id === input.grantId)) {
          return { grant: null, revoked: false }
        }
        const grant = yield* workspace.revokeGrant({
          grantId: input.grantId,
          revokedAt: input.revokedAt,
        })
        return { grant, revoked: grant !== null }
      }

      if (action === "turns.submit") {
        const input = yield* Schema.decodeUnknownEffect(
          RuntimeRpcTurnsSubmitParamsSchema,
        )(payload ?? {}, { onExcessProperty: "error" })
        const targetSpaceId =
          input.to.kind === "space"
            ? input.to.spaceId
            : input.to.kind === "task"
              ? Option.getOrUndefined(
                  yield* (yield* TaskQueryService).getTask(input.to.taskId),
                )?.spaceRef.spaceId
              : undefined
        yield* assertRuntimeCommandAppAccess({
          action,
          spaceId: targetSpaceId ?? null,
        })
        const author = personRef(personId)
        const request = yield* Effect.serviceOption(GatewayRequestAuth)
        const outcome = yield* (yield* TurnIntake)
          .submit({
            key: input.idempotencyKey,
            author,
            to: input.to,
            origin: { kind: "external", source: "runtime.turns.submit" },
            sentBy: sentByPerson(Option.getOrUndefined(request)?.auth)
              ? "person"
              : "runtime",
            submission: input.submission,
            requestedAt: input.requestedAt,
            start: { kind: "agent" },
            ...turnChoices(input),
          })
          .pipe(
            Effect.catch((error) =>
              error.committedTaskId === undefined
                ? Effect.fail(error)
                : Effect.gen(function* () {
                    const task = yield* (yield* TaskQueryService).getTask(
                      error.committedTaskId!,
                    )
                    if (Option.isNone(task)) return yield* Effect.fail(error)
                    return {
                      kind: "task_created" as const,
                      spaceId: task.value.spaceRef.spaceId,
                      rootId: task.value.rootRef.taskId,
                      taskId: task.value.taskId,
                    }
                  }),
            ),
          )
        const task = yield* (yield* TaskQueryService).getTaskForOwner({
          taskId: outcome.taskId,
          ownerPrincipal: author,
        })
        if (task._tag === "None") {
          return yield* Effect.fail(
            new Error(`Turn Task ${outcome.taskId} was not found.`),
          )
        }
        return {
          outcome: {
            kind: outcome.kind,
            spaceId: outcome.spaceId,
            rootId: outcome.rootId,
            taskId: outcome.taskId,
          },
          task: task.value,
        }
      }

      if (action === "interactions.read") {
        const input = yield* Schema.decodeUnknownEffect(
          RuntimeRpcInteractionsReadParamsSchema,
        )(payload)
        const viewer = personRef(personId)
        const interaction = yield* readAddressedInteraction({
          viewer,
          requestId: input.requestId,
        })
        if (interaction === null)
          return yield* Effect.fail(
            new Error("The addressed interaction was not found."),
          )
        yield* assertRuntimeCommandAppAccess({
          action,
          spaceId: interaction.spaceId,
        })
        return { interaction }
      }

      if (action === "interactions.list") {
        const viewer = personRef(personId)
        const requestAuth = yield* Effect.serviceOption(GatewayRequestAuth)
        const auth = Option.getOrUndefined(requestAuth)?.auth
        const restrictedSpaces =
          auth?.authPrincipal === "app_token" &&
          (auth.fleetSession || auth.appSpaceIds != null)
            ? new Set(auth.appSpaceIds ?? [])
            : null
        const interactions = (yield* listAddressedInteractions({
          viewer,
        })).filter(
          (interaction) =>
            restrictedSpaces === null ||
            restrictedSpaces.has(interaction.spaceId),
        )
        const database = yield* SqliteGatewayDatabase
        const allBlockers = yield* listPersonAddressedBlockers({
          viewer,
        })
        const blockers =
          restrictedSpaces === null
            ? allBlockers
            : (yield* Effect.forEach(allBlockers, (blocker) =>
                database.db
                  .select({ spaceId: taskRows.spaceId })
                  .from(taskRows)
                  .where(eq(taskRows.taskId, blocker.taskId))
                  .get()
                  .pipe(
                    Effect.map((row) =>
                      row !== undefined && restrictedSpaces.has(row.spaceId)
                        ? [blocker]
                        : [],
                    ),
                    Effect.orElseSucceed(() => []),
                  ),
              )).flat()
        return {
          interactions: yield* Effect.forEach(interactions, (interaction) =>
            Effect.gen(function* () {
              const interactionPayload = payloadRecord(interaction.payload)
              const space = yield* readRulesSpace(
                yield* SqliteGatewayDatabase,
                interaction.spaceId,
              )
              return {
                ...interaction,
                spaceSlug: space.slug,
                delivery: yield* resolvePersonalInteractionDelivery({
                  viewer,
                  addressing: interaction.addressing,
                  payload: interaction.payload,
                  taskId: interaction.taskId,
                  recordFamily:
                    interaction.kind === "permission"
                      ? "approval"
                      : interaction.kind === "question"
                        ? "question"
                        : "interaction",
                }),
                presentation: payloadRecord(interactionPayload.presentation),
              }
            }),
          ),
          blockers,
        }
      }

      if (action === "interactions.request") {
        const body = payloadRecord(payload)
        const now = nowIso()
        const taskInteractions = yield* TaskInteractionService
        const interaction = {
          personId,
          id: payloadString(
            body,
            "requestId",
            `interaction:${crypto.randomUUID()}`,
          ),
          kind: payloadString(body, "kind", "generic"),
          status: "pending",
          payload: body,
          response: null,
          createdAt: now,
          updatedAt: now,
        } satisfies TaskInteractionRequestRecord
        const syncEvent = createRuntimeEvent({
          personId,
          type: "runtime.interaction.asked",
          source: "runtime_interaction",
          requestId: interaction.id,
          threadId: interactionPayloadThreadId(body) || undefined,
          runId: interactionPayloadRunId(body) || undefined,
          properties: {
            requestId: interaction.id,
            kind: interaction.kind,
            taskId: interactionPayloadTaskId(body) || undefined,
            attemptId: interactionPayloadAttemptId(body) || undefined,
            status: interaction.status,
          },
        })
        const persisted = yield* taskInteractions.request({
          interaction,
          requester: "runtime.command",
          syncEvent,
        })
        return {
          interaction: {
            id: persisted.id,
            rootId: persisted.rootId,
            taskId: persisted.taskId,
            spaceId: persisted.spaceId,
            status: persisted.status,
            addressing: persisted.addressing,
          },
        }
      }

      if (action === "interactions.reply") {
        const body = payloadRecord(payload)
        const requestId = payloadString(body, "requestId")
        const caller = yield* callerAppConnection()
        const fromChannel = Option.isNone(caller)
          ? Option.none()
          : yield* channelSentRequest({
              personId,
              connectionId: caller.value,
              requestId,
            })
        if (Option.isNone(fromChannel) && body.presser !== undefined)
          return yield* new ChannelReplyRefused({
            code: "not_sent_here",
            message: `Request ${requestId} was not sent to a chat this caller serves, so no press answers it.`,
          })
        if (Option.isNone(fromChannel)) {
          const viewer = personRef(personId)
          const interaction = yield* readAddressedInteraction({
            viewer,
            requestId,
          })
          if (interaction !== null) {
            yield* assertRuntimeCommandAppAccess({
              action,
              spaceId: interaction.spaceId,
            })
          }
        }
        const { answerer, replied } =
          Option.isSome(caller) && Option.isSome(fromChannel)
            ? yield* replyFromChannel({
                personId,
                connectionId: caller.value,
                payload: body,
              })
            : {
                answerer: personId,
                replied: yield* submitInteractionReply({
                  personId,
                  requestId,
                  response: body,
                }),
              }
        if ("awaiting" in replied) return replied
        const syncEvent = createRuntimeEvent({
          personId: answerer,
          type: "runtime.interaction.replied",
          source: "runtime_interaction",
          requestId,
          threadId: replied.threadId,
          ...(replied.attemptId ? { runId: replied.attemptId } : {}),
          spaceId: replied.spaceId,
          properties: {
            requestId,
            kind: replied.interaction.kind,
            rootId: replied.rootId,
            taskId: replied.taskId,
            attemptId: replied.attemptId,
            answerRef: replied.answerRef,
            wakeEvidenceRef: replied.wakeEvidenceRef,
            status: replied.interaction.status,
          },
        })
        if (!replied.replayed) yield* eventBus.publish(syncEvent)
        return replied
      }

      if (action === "channels.register") {
        const input = yield* Schema.decodeUnknownEffect(
          RuntimeRpcChannelsRegisterParamsSchema,
        )(payload ?? {}, { onExcessProperty: "error" })
        yield* assertRuntimeCommandAppAccess({ action })
        return {
          channel: yield* registerChannel({ personId, params: input }),
          registered: true,
        }
      }

      if (action === "channels.inbound.submit") {
        const input = yield* Schema.decodeUnknownEffect(
          RuntimeRpcChannelsInboundSubmitParamsSchema,
        )(payload ?? {}, { onExcessProperty: "error" })
        yield* assertRuntimeCommandAppAccess({ action })
        return yield* submitChannelInbound({ personId, params: input })
      }

      if (action === "channels.unregister") {
        const input = yield* Schema.decodeUnknownEffect(
          RuntimeRpcChannelsUnregisterParamsSchema,
        )(payload ?? {}, { onExcessProperty: "error" })
        yield* assertRuntimeCommandAppAccess({ action })
        const deleted = yield* unregisterChannel({
          personId,
          channelId: input.channelId,
        })
        return { channelId: input.channelId, deleted }
      }

      if (action === "apps.ingress.enqueue") {
        const body = yield* Schema.decodeUnknownEffect(
          RuntimeRpcAppsIngressEnqueueParamsSchema,
        )(payload ?? {}, { onExcessProperty: "error" })
        yield* assertRuntimeCommandAppAccess({
          action,
          spaceSlug: body.spaceSlug ?? null,
        })
        const ingressIdentity = yield* runtimeIngressConnection({
          principal: yield* resolveRuntimeIngressPrincipal({ personId }),
          requestedConnectionId: body.connectionId ?? null,
          requestedAppId: body.appId ?? null,
          internalConnectionId: "connection:runtime",
        })
        const admitted = yield* submitAuthenticatedAppIngress({
          connectionRef: ingressIdentity.connectionId,
          appId: ingressIdentity.appId,
          eventType: body.type,
          content: body.content,
          externalEventId: body.externalEventId ?? null,
          workerRef: "runtime.apps.ingress",
        })
        return {
          accepted: true,
          eventId: admitted.result.arrivalId,
          ingressEventId: admitted.result.arrivalId,
          arrivalId: admitted.result.arrivalId,
          admission: admitted.result.admission,
          deliveryDeferred: admitted.result.deliveryDeferred,
        }
      }

      return yield* Effect.fail(
        new Error(`Unsupported runtime command action: ${action}`),
      )
    }),
  status: () =>
    Effect.gen(function* () {
      const userRuntime = yield* UserRuntimeService
      const auth = yield* UsersAuthService
      const personId = yield* auth.currentPersonId()
      const runtime = yield* userRuntime.get(personId)
      return {
        personId,
        runtimeInstanceId: runtime?.runtimeInstanceId ?? null,
        ready: runtime?.ready ?? false,
        lifecycleState: runtime?.lifecycleState ?? "stopped",
        heartbeatAt: runtime?.heartbeatAt ?? null,
        startedAt: runtime?.startedAt ?? null,
        stoppedAt: runtime?.stoppedAt ?? null,
        updatedAt: runtime?.updatedAt ?? null,
        refreshReason: runtime?.refreshReason ?? null,
        stopReason: runtime?.stopReason ?? null,
        socketConnectionId: runtime?.socketConnectionId ?? null,
        socketClientKind: runtime?.socketClientKind ?? null,
        socketConnectedAt: runtime?.socketConnectedAt ?? null,
        socketDisconnectedAt: runtime?.socketDisconnectedAt ?? null,
        restartCount: runtime?.restartCount ?? 0,
        restartAfterAt: runtime?.restartAfterAt ?? null,
        lastError: runtime?.lastError ?? null,
      }
    }),
} satisfies ServiceOperations<RuntimeCommandServiceApi>

type RuntimeCommandOperationServices = Effect.Services<
  ReturnType<
    (typeof runtimeCommandOperations)[keyof typeof runtimeCommandOperations]
  >
>

export const outerRuntimeCommandServiceLayer = Layer.effect(
  RuntimeCommandService,
  Effect.gen(function* () {
    const services = yield* capturedServices<RuntimeCommandOperationServices>()
    return RuntimeCommandService.of({
      execute: (input) =>
        runtimeCommandOperations.execute(input).pipe(Effect.provide(services)),
      status: () =>
        runtimeCommandOperations.status().pipe(Effect.provide(services)),
    })
  }),
)
