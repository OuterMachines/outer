import { personRef } from "@outer/gate/contracts/context-identity"
import type { GatewayRecord } from "@outer/gate/contracts/common"
import type { PreparedSkillSelectionRequest } from "@outer/gate/contracts/prepared-skill"
import type { CommandExecuteInput, GatewayCommandDefinition } from "@outer/gate"
import { outerTaskAddress } from "@outer/gate/contracts"
import {
  type TaskView,
  taskLabel,
  taskShortIdMatches,
} from "@outer/gate/contracts/task"
import { Effect, Option, Result } from "effect"
import { capturedServices } from "#outer/effect/captured-services"
import {
  CommandContribution,
  defineCommand,
  defineCommandHandler,
} from "#outer/runtime/services/command-contribution-service"
import { resolveSkillCommandForSpace } from "#outer/runtime/services/skill-command-resolver"
import { TurnIntake } from "#outer/task/ingress/turn-intake"
import { TaskQueryService } from "#outer/task/queries/service"
import { standingSpaceIdOf } from "#outer/spaces/designations"
import { RUNTIME_COMMAND_TASK_SOURCE } from "#outer/task/ingress/target-admitted-task"

const COMMAND_SURFACES = ["prompt", "palette"] as const
const DEFAULT_TASK_LIST_LIMIT = 10

function commandSummary(input: {
  readonly command: GatewayCommandDefinition
  readonly executeInput: CommandExecuteInput
}) {
  const argumentsText = input.executeInput.arguments?.trim()
  if (argumentsText) return argumentsText
  return input.command.title || `/${input.command.name}`
}

function taskAddressFor(input: {
  readonly spaceSlug: string
  readonly personId: string
  readonly task: TaskView
}) {
  return Result.match(
    outerTaskAddress(
      { identity: input.personId.trim(), space: input.spaceSlug.trim() },
      input.task.taskId,
    ),
    {
      onFailure: (error) => Effect.fail(new Error(error.message)),
      onSuccess: (address) => Effect.succeed(address),
    },
  )
}

function escapeTableCell(value: string): string {
  return (value ?? "").replaceAll("|", "\\|").replaceAll("\n", " ").trim()
}

function recentTaskMessage(input: {
  readonly task: ReadonlyArray<TaskView>
  readonly spaceSlug: string
}) {
  if (input.task.length === 0) {
    return `No recent Task found in #${input.spaceSlug}.`
  }

  const rows = input.task.map((task) =>
    [
      escapeTableCell(taskLabel(task)),
      escapeTableCell(task.updatedAt),
      escapeTableCell(task.status),
    ].join(" | "),
  )

  return [
    `${input.task.length} most recent Task items in #${input.spaceSlug}:`,
    "",
    "| Task | Updated | Status |",
    "| --- | --- | --- |",
    ...rows.map((row) => `| ${row} |`),
  ].join("\n")
}

function submitTaskCommand(input: {
  readonly command: GatewayCommandDefinition
  readonly executeInput: CommandExecuteInput
  readonly personId: string
  readonly spaceSlug: string
  readonly spaceId?: string | undefined
  readonly summaryOverride?: string
  readonly preparedSkillSelectionRequest?: PreparedSkillSelectionRequest
}) {
  return Effect.gen(function* () {
    const taskQueries = yield* TaskQueryService
    const summary =
      input.summaryOverride ??
      commandSummary({
        command: input.command,
        executeInput: input.executeInput,
      })
    const surface = input.executeInput.surface ?? "prompt"
    const commandMetadata: GatewayRecord = {
      command: input.executeInput.command,
      commandName: input.command.name,
      commandId: input.command.id,
      commandTitle: input.command.title,
      surface,
      arguments: input.executeInput.arguments ?? "",
      metadata: input.executeInput.metadata ?? {},
    }
    if (input.preparedSkillSelectionRequest)
      commandMetadata.preparedSkillSelectionRequest =
        input.preparedSkillSelectionRequest
    const externalIdempotencyKey =
      input.executeInput.idempotencyKey?.trim() ||
      input.executeInput.itemID?.trim()
    const requestedAtRaw =
      input.executeInput.metadata?.requestedAt ??
      input.executeInput.metadata?.occurredAt
    const requestedAt =
      typeof requestedAtRaw === "string" && requestedAtRaw.trim()
        ? requestedAtRaw.trim()
        : new Date().toISOString()
    const author = personRef(input.personId)
    const spaceId =
      input.spaceId ??
      Option.getOrUndefined(
        yield* standingSpaceIdOf(input.personId, input.spaceSlug),
      )
    if (spaceId === undefined)
      return yield* Effect.fail(
        new Error(`Space "${input.spaceSlug}" was not found.`),
      )
    const metadata = {
      source: RUNTIME_COMMAND_TASK_SOURCE,
      command: input.executeInput.command,
      commandName: input.command.name,
      commandId: input.command.id,
    }
    const accepted = yield* (yield* TurnIntake).submit({
      key: `runtime-command:${surface}:${input.command.id}:${externalIdempotencyKey ?? crypto.randomUUID()}`,
      author,
      to: { kind: "new_root", spaceId, rootMetadata: metadata },
      origin: {
        kind: "user",
        source: RUNTIME_COMMAND_TASK_SOURCE,
        metadata: { surface },
      },
      sentBy: "runtime",
      submission: {
        kind: "command",
        summary,
        parts: [
          {
            kind: "command",
            text: summary,
            metadata: commandMetadata,
          },
        ],
        metadata: commandMetadata,
      },
      requestedAt,
      start: { kind: "agent" },
      taskMetadata: metadata,
    })
    const maybeTask = yield* taskQueries.getTaskForIdentity({
      taskId: accepted.taskId,
      identity: {
        personId: input.personId,
        spaceId,
      },
    })
    if (Option.isNone(maybeTask)) {
      return yield* Effect.fail(
        new Error(`Accepted Task "${accepted.taskId}" could not be reloaded.`),
      )
    }
    const task = maybeTask.value
    const address = yield* taskAddressFor({
      task,
      personId: input.personId,
      spaceSlug: input.spaceSlug,
    })
    return {
      type: "task.submitted" as const,
      accepted: true as const,
      taskId: task.taskId,
      address,
      task,
      message: `Created Task ${task.taskId}: ${address}`,
    }
  })
}

function inspectTaskCommand(input: {
  readonly command: GatewayCommandDefinition
  readonly executeInput: CommandExecuteInput
  readonly personId: string
  readonly spaceSlug: string
  readonly spaceId: string | null
}) {
  return Effect.gen(function* () {
    const taskQueries = yield* TaskQueryService
    const requestedLimit =
      input.command.action.type === "task.inspect" &&
      Number.isFinite(input.command.action.limit)
        ? Math.floor(input.command.action.limit ?? DEFAULT_TASK_LIST_LIMIT)
        : DEFAULT_TASK_LIST_LIMIT
    const limit = Math.max(1, Math.min(requestedLimit, DEFAULT_TASK_LIST_LIMIT))
    const query = input.executeInput.arguments?.trim().toLowerCase() ?? ""
    const spaceId =
      input.spaceId ??
      Option.getOrUndefined(
        yield* standingSpaceIdOf(input.personId, input.spaceSlug),
      )
    if (spaceId === undefined)
      return yield* Effect.fail(
        new Error(`Space "${input.spaceSlug}" was not found.`),
      )
    const allTask = yield* taskQueries.listTaskForIdentity({
      identity: {
        personId: input.personId,
        spaceId,
      },
    })
    const filtered = query
      ? allTask.filter(
          (task) =>
            [
              task.taskId,
              task.title ?? "",
              task.goalContent.statement ?? "",
              task.status,
            ].some((value) => value.toLowerCase().includes(query)) ||
            taskShortIdMatches(task.shortId, query),
        )
      : allTask
    const task = [...filtered]
      .sort((left, right) => {
        const byUpdatedAt =
          Date.parse(right.updatedAt) - Date.parse(left.updatedAt)
        return byUpdatedAt !== 0
          ? byUpdatedAt
          : right.taskId.localeCompare(left.taskId)
      })
      .slice(0, limit)
    return {
      type: "task.inspected" as const,
      spaceSlug: input.spaceSlug,
      limit,
      task,
      message: recentTaskMessage({ task, spaceSlug: input.spaceSlug }),
    }
  })
}

const submitSkillCommand = (input: {
  readonly command: GatewayCommandDefinition
  readonly executeInput: CommandExecuteInput
  readonly personId: string
  readonly spaceSlug: string
  readonly spaceId: string | null
}) =>
  Effect.gen(function* () {
    const skill = yield* resolveSkillCommandForSpace({
      spaceSlug: input.spaceSlug,
      commandName: input.executeInput.command,
    })
    if (skill === null) {
      return yield* Effect.fail(
        new Error(`Unknown command "${input.executeInput.command.trim()}".`),
      )
    }
    return yield* submitTaskCommand({
      command: input.command,
      executeInput: input.executeInput,
      personId: input.personId,
      spaceSlug: input.spaceSlug,
      spaceId: input.spaceId ?? undefined,
      summaryOverride: input.executeInput.arguments?.trim() || `/${skill.name}`,
      preparedSkillSelectionRequest: skill.preparedSkillSelectionRequest,
    })
  })

export const taskCommandContribution = Effect.map(
  capturedServices<
    Effect.Services<
      ReturnType<typeof inspectTaskCommand | typeof submitSkillCommand>
    >
  >(),
  (services) =>
    CommandContribution.layer({
      id: "task",
      commands: [
        defineCommand({
          id: "task.inspect",
          name: "task",
          title: "Recent Task",
          description: "Inspect recent Tasks in this space.",
          source: "command",
          surfaces: [...COMMAND_SURFACES],
          action: { type: "task.inspect", limit: DEFAULT_TASK_LIST_LIMIT },
          entrypoint: { kind: "no-view", actionType: "task.inspect" },
        }),
      ],
      handlers: [
        defineCommandHandler({
          actionType: "task.inspect",
          execute: ({ command, input, personId, spaceSlug, spaceId }) =>
            inspectTaskCommand({
              command,
              executeInput: input,
              personId,
              spaceSlug,
              spaceId,
            }).pipe(Effect.provide(services)),
        }),
        defineCommandHandler({
          actionType: "prompt.template",
          execute: ({ command, input, personId, spaceSlug, spaceId }) =>
            submitSkillCommand({
              command,
              executeInput: input,
              personId,
              spaceSlug,
              spaceId,
            }).pipe(Effect.provide(services)),
        }),
      ],
    }),
)
