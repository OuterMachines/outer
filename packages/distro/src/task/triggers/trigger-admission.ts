import { outerSpaceFolders } from "#outer/database/space-folder-schema"
import { taskRows } from "#outer/execution-core/task-row-schema"
import { staticPreparedTriggerSourceCatalog } from "#outer/spaces/services/trigger-sources"
import {
  listActiveGatewayPluginRuntimeSourcesForUser,
  pluginScopeForSpace,
} from "#outer/plugins/plugin-sources"
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv"
import { OuterMcpRuntime } from "#outer/apps/mcp-runtime"
import {
  MCP_EVENTS_EXTENSION,
  MCP_EVENTS_PROTOCOL_VERSION,
} from "#outer/mcp/events-client"
import {
  taskTriggerLabel,
  TASK_MCP_EVENT_SOURCE,
  TASK_WEBHOOK_SOURCE,
  type TaskTrigger,
  type TaskTriggerInput,
} from "@outer/gate/contracts/task-trigger"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import {
  RuntimeSchedulerProviderService,
  SchedulerProviderError,
} from "@outer/services/scheduler"
import type { SpaceRules } from "@outer/gate/contracts/space-rules"
import type { AdmitSubmissionTaskPlan } from "@outer/gate/contracts/admit-submission"
import { eq } from "drizzle-orm"
import { Data, Effect, Option, Schema } from "effect"
import { readFolderSharing } from "#outer/folders/folder-stream"
import { prewarmFolderTrusted } from "#outer/folders/prewarm"
import { SpaceFolderRepository } from "#outer/folders/repository"
import { spaceOwnerOf } from "#outer/spaces/space-standing"
import { SpaceFolderIdSchema } from "@outer/gate/contracts/space-folders"
import { FleetMembership } from "#outer/computers/fleet-membership"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { personRef } from "@outer/gate/contracts/context-identity"

type TriggeredTaskPlan = Pick<
  AdmitSubmissionTaskPlan,
  "external" | "lineage" | "standing"
>

const scheduleProviderUnavailable = () =>
  Effect.fail(
    new SchedulerProviderError({
      code: "failure",
      message: "This computer has no scheduler to admit a schedule trigger.",
    }),
  )

export const scheduleProviderOrUnavailable = Effect.serviceOption(
  RuntimeSchedulerProviderService,
).pipe(
  Effect.map((provider) =>
    Option.getOrElse(provider, () =>
      RuntimeSchedulerProviderService.of({
        validate: scheduleProviderUnavailable,
        nextOccurrence: scheduleProviderUnavailable,
        latestOccurrence: scheduleProviderUnavailable,
      }),
    ),
  ),
)

export class TaskTriggerAdmissionError extends Data.TaggedError(
  "TaskTriggerAdmissionError",
)<{
  readonly trigger: string
  readonly message: string
  readonly cause?: unknown
}> {}

export function timedTaskTriggers(input: {
  readonly triggers: ReadonlyArray<TaskTriggerInput>
  readonly admittedAt: string
}) {
  return Effect.forEach(input.triggers, (trigger) =>
    Effect.gen(function* () {
      const label = taskTriggerLabel(trigger.source)
      if (trigger.source.kind !== "schedule") return { ...trigger, label }
      const nextAt = yield* firstScheduleTime({
        source: trigger.source,
        after: input.admittedAt,
      }).pipe(
        Effect.mapError(
          (cause) =>
            new TaskTriggerAdmissionError({
              trigger: trigger.key,
              message: `Trigger ${trigger.key} has a schedule its scheduler refuses: ${cause.message}`,
              cause,
            }),
        ),
      )
      if (nextAt === null)
        return yield* new TaskTriggerAdmissionError({
          trigger: trigger.key,
          message: `Trigger ${trigger.key} has a schedule with no future time.`,
        })
      return { ...trigger, label, nextAt }
    }),
  ).pipe(Effect.map((triggers): ReadonlyArray<TaskTrigger> => triggers))
}

const prewarmMayWatch = (input: {
  readonly database: SqliteGatewayDatabaseService
  readonly folderId: string
  readonly folderSpaceId: string
  readonly spaceId: string
}) =>
  Effect.gen(function* () {
    const owner = yield* spaceOwnerOf(input.database, input.spaceId)
    if (owner?.kind !== "context_identity") return false
    if (input.folderSpaceId !== input.spaceId) {
      const attached = (yield* readFolderSharing({
        database: input.database,
        spaceId: input.folderSpaceId,
        folderId: input.folderId,
      })).attachments.get(input.spaceId)
      if (attached === undefined || attached.attachedBy === null) return false
      const repository = yield* Effect.serviceOption(SpaceFolderRepository)
      if (Option.isNone(repository)) return false
      yield* repository.value.assertFetchAuthorized(
        { kind: "context_identity", contextIdentityId: owner.id },
        yield* Schema.decodeUnknownEffect(SpaceFolderIdSchema)(input.folderId),
      )
    }
    return yield* prewarmFolderTrusted({
      database: input.database,
      folderId: input.folderId,
      folderSpaceId: input.folderSpaceId,
      ownerId: owner.id,
    })
  }).pipe(Effect.orElseSucceed(() => false))

export function admitTaskTriggerSources(input: {
  readonly triggers: ReadonlyArray<TaskTrigger>
  readonly task: TriggeredTaskPlan
  readonly spaceId: string
  readonly personId: string
  readonly rules: SpaceRules | null
  readonly prewarm?: boolean | undefined
}) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const refuse = (trigger: string, message: string, cause?: unknown) =>
      Effect.fail(new TaskTriggerAdmissionError({ trigger, message, cause }))
    for (const trigger of input.triggers) {
      const source = trigger.source
      if (source.kind === "task_settled" && source.taskId !== undefined) {
        const watched = yield* database.db
          .select({
            spaceId: taskRows.spaceId,
            personId: taskRows.personId,
          })
          .from(taskRows)
          .where(eq(taskRows.taskId, source.taskId))
          .get()
          .pipe(
            Effect.mapError(
              (cause) =>
                new TaskTriggerAdmissionError({
                  trigger: trigger.key,
                  message: "The watched Task is unreadable.",
                  cause,
                }),
            ),
          )
        if (
          watched === undefined ||
          (watched.spaceId !== input.spaceId &&
            watched.personId !== input.personId)
        )
          return yield* refuse(
            trigger.key,
            `Trigger ${trigger.key} watches Task ${source.taskId}, which this Task's author cannot see.`,
          )
      }
      if (source.kind === "folder_changed") {
        const folder = yield* database.db
          .select({ spaceId: outerSpaceFolders.spaceId })
          .from(outerSpaceFolders)
          .where(eq(outerSpaceFolders.folderId, source.folderId))
          .get()
          .pipe(
            Effect.mapError(
              (cause) =>
                new TaskTriggerAdmissionError({
                  trigger: trigger.key,
                  message: "The watched Folder is unreadable.",
                  cause,
                }),
            ),
          )
        if (
          folder === undefined ||
          (input.prewarm === true
            ? !(yield* prewarmMayWatch({
                database,
                folderId: source.folderId,
                folderSpaceId: folder.spaceId,
                spaceId: input.spaceId,
              }))
            : folder.spaceId !== input.spaceId)
        )
          return yield* refuse(
            trigger.key,
            `Trigger ${trigger.key} watches Folder ${source.folderId}, which is not in this Task's Space.`,
          )
      }
      if (source.kind === "source") {
        const catalog = yield* staticPreparedTriggerSourceCatalog().pipe(
          Effect.mapError(
            (cause) =>
              new TaskTriggerAdmissionError({
                trigger: trigger.key,
                message: "The Space's trigger sources are unavailable.",
                cause,
              }),
          ),
        )
        const offered = catalog.sources.find(
          (entry) =>
            entry.availability !== "installable" &&
            entry.source.bundle === source.bundle &&
            entry.source.event === source.event,
        )
        if (offered === undefined)
          return yield* refuse(
            trigger.key,
            `Trigger ${trigger.key} listens to ${source.bundle} ${source.event}, an unavailable source.`,
          )
        if (
          source.bundle === TASK_WEBHOOK_SOURCE.bundle &&
          source.event === TASK_WEBHOOK_SOURCE.event &&
          source.webhook === undefined
        )
          return yield* refuse(
            trigger.key,
            "The built-in webhook source requires a Task-owned webhook configuration.",
          )
        if (source.webhook !== undefined) {
          if (
            source.bundle !== TASK_WEBHOOK_SOURCE.bundle ||
            source.event !== TASK_WEBHOOK_SOURCE.event
          )
            return yield* refuse(
              trigger.key,
              "Task webhooks use the built-in outer/webhook.received source.",
            )
          if (input.task.standing !== true)
            return yield* refuse(
              trigger.key,
              "A webhook subscription belongs to a standing Task.",
            )
          if (
            !offered.source.delivery.some(
              (delivery) => delivery.mode === "webhook",
            )
          )
            return yield* refuse(
              trigger.key,
              "This source does not offer webhook delivery.",
            )
          const membership = yield* Effect.serviceOption(FleetMembership)
          const local = yield* Effect.serviceOption(LocalComputerIdentity)
          if (Option.isNone(membership) || Option.isNone(local))
            return yield* refuse(
              trigger.key,
              "The person's paired computers are unavailable.",
            )
          const computers = yield* membership.value.computers({
            personId: input.personId,
            owner: personRef(input.personId),
          })
          const self = yield* local.value.current().pipe(
            Effect.mapError(
              (cause) =>
                new TaskTriggerAdmissionError({
                  trigger: trigger.key,
                  message: "This computer's identity is unreadable.",
                  cause,
                }),
            ),
          )
          const receiver = source.webhook.computer
          if (
            !(
              (receiver === self.computerId &&
                !computers.departed.has(self.computerId)) ||
              [...computers.members.values()].some(
                (member) => member.identity.computerId === receiver,
              )
            )
          )
            return yield* refuse(
              trigger.key,
              "The webhook receiver must be one of your computers from computers.json.",
            )
        }
        const applying = new Set(
          (yield* listActiveGatewayPluginRuntimeSourcesForUser(input.personId, {
            scope: yield* pluginScopeForSpace({
              spaceId: input.spaceId,
              personId: input.personId,
            }),
          })).map((plugin) => plugin.pluginId),
        )
        if (
          offered.publisher.kind === "plugin" &&
          !applying.has(offered.publisher.id)
        )
          return yield* refuse(
            trigger.key,
            `Trigger ${trigger.key} listens to ${source.bundle} ${source.event}, but this Space's rules do not turn on the plugin ${offered.publisher.id} that offers it.`,
          )
        const mcpRefusal = yield* mcpSubscriptionRefusal({
          trigger,
          spaceId: input.spaceId,
          personId: input.personId,
        })
        if (mcpRefusal !== undefined)
          return yield* refuse(trigger.key, mcpRefusal)
      }
    }
    return yield* Effect.void
  })
}

const argumentsValidator = new AjvJsonSchemaValidator()

function mcpSubscriptionRefusal(input: {
  readonly trigger: TaskTrigger
  readonly spaceId: string
  readonly personId: string
}) {
  return Effect.gen(function* () {
    const source = input.trigger.source
    const key = input.trigger.key
    if (source.kind !== "source") return undefined
    const named =
      source.bundle === TASK_MCP_EVENT_SOURCE.bundle &&
      source.event === TASK_MCP_EVENT_SOURCE.event
    if (!named)
      return source.mcp === undefined
        ? undefined
        : `Trigger ${key} has mcp, which only outer/mcp.event takes.`
    const mcp = source.mcp
    if (mcp === undefined)
      return `Trigger ${key} listens to outer/mcp.event, which needs mcp: {server, event, arguments}.`
    if (mcp.from !== undefined)
      return `Trigger ${key} sets mcp.from, which Outer records itself when the subscription starts.`
    const runtime = yield* Effect.serviceOption(OuterMcpRuntime)
    if (Option.isNone(runtime))
      return `Trigger ${key} listens to an MCP event, and this computer has no MCP runtime to check it.`
    const learned = yield* runtime.value.eventTypes({
      personId: input.personId,
      spaceId: input.spaceId,
      serverId: mcp.server,
    })
    if (learned === undefined)
      return `Trigger ${key} listens to ${mcp.server}, which is not one of this Space's remote MCP servers.`
    if (!learned.offered)
      return `Trigger ${key} listens to ${mcp.server}, which offers no events: it does not advertise the ${MCP_EVENTS_EXTENSION} extension at protocol ${MCP_EVENTS_PROTOCOL_VERSION}.`
    const event = learned.events.find(
      (candidate) => candidate.name === mcp.event,
    )
    if (event === undefined)
      return `Trigger ${key} listens to ${mcp.server} event ${mcp.event}, which the server does not list; it lists ${learned.events.map((candidate) => candidate.name).join(", ") || "none"}.`
    if (!event.delivery.some((mode) => mode === "poll" || mode === "push"))
      return `Trigger ${key} listens to ${mcp.server} event ${mcp.event}, which the server offers only by webhook, and Outer takes MCP events only by poll or push.`
    const checked = argumentsValidator.getValidator(event.inputSchema)(
      mcp.arguments,
    )
    return checked.valid
      ? undefined
      : `Trigger ${key}'s arguments do not fit ${mcp.server} event ${mcp.event}'s inputSchema: ${checked.errorMessage}`
  })
}

function firstScheduleTime(input: {
  readonly source: Extract<TaskTrigger["source"], { kind: "schedule" }>
  readonly after: string
}) {
  return Effect.gen(function* () {
    const provider = yield* RuntimeSchedulerProviderService
    yield* provider.validate({
      schedule: input.source.schedule,
      timezone: input.source.timezone,
    })
    return (yield* provider.nextOccurrence({
      schedule: input.source.schedule,
      timezone: input.source.timezone,
      after: input.after,
    })).at
  })
}
