import type { EffectiveWebAccess } from "@outer/gate/contracts/space-place-permission"
import { spaceRulesForTask } from "#outer/spaces/space-rules"
import { dependencyResultTexts } from "#outer/task/core/dependency-result-text"
import { typedByPerson } from "#outer/conversation/typed-by-person"
import {
  endedCallMissed,
  sentMarksFrom,
  taskSendFacts,
} from "#outer/task/core/sent-marks"
import { ConversationReader } from "#outer/conversation/conversation-reader"
import { openWorkspaceChildren } from "#outer/execution-host/parent-workspace"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { TaskQueryService } from "#outer/task/queries/service"
import { taskSpaceTenancyPersonId } from "#outer/task/invocation/runtime/task-runtime-context"
import { programHostCallables } from "#outer/task/core/program-callables"
import {
  loadedPluginsForUser,
  pluginScopeForSpace,
} from "#outer/plugins/plugin-sources"
import { applicablePlace } from "#outer/plugins/plugin-scope"
import {
  ResolvedAttemptStartInputSchema,
  type AttemptStartInput,
} from "@outer/gate/contracts/invocation"
import {
  TaskDependencyInputSchema,
  type TaskView,
} from "@outer/gate/contracts/task"
import { TaskProgramSchema } from "@outer/gate/contracts/task-execution"
import { SpaceRulesPoliciesSchema } from "@outer/gate"
import {
  callableAdmissionExposure,
  EMPTY_SPACE_CALLABLE_ADMISSION_POLICY,
} from "@outer/gate/contracts/callable-admission"
import { Effect, Option, Schema, type Types } from "effect"
import { readFiredTriggerEvent } from "#outer/task/triggers/task-triggers"
import { deliverySenderAccount } from "#outer/task/triggers/delivery-sender"
import { captureSpaceCallableInventory } from "#outer/spaces/callable-inventory"
import { spaceOffersTranscription } from "#outer/apps/services/dictation-selection"
import { spaceOffersImages } from "#outer/apps/services/image-selection"
import { AccountSettingsReader } from "#outer/users/account-files"
import {
  programOperationsOf,
  shellTaskRunOff,
  taskToolsAllow,
} from "#outer/spaces/callable-admission"
import { SpaceRuntimeContextMap } from "#outer/task/invocation/runtime/space-runtime-context-map-contract"
import { resolveTaskRuntimeContext } from "#outer/task/invocation/runtime/task-runtime-context"
import { executionSurfaceExecutorId } from "#outer/task/invocation/runtime/default-processor-execution"
import { selectedSpaceExecutionSurfaceId } from "#outer/task/invocation/runtime/execution-surface-model-tools"
import {
  type ProgramDependencyResult,
  ProgramOptionsSchema,
  ProgramTriggerInputSchema,
  ProgramTaskInputSchema,
  programInputResultBytes,
} from "#outer/task/core/program-source"

const DEPENDENCY_RESULT_INLINE_BYTES = 65_536

function settledTask(task: Pick<TaskView, "settlement" | "currentRevision">) {
  return (
    (task.settlement ?? task.currentRevision?.settlement)?.lifecycle ===
    "terminal"
  )
}

function runningDependencies(input: {
  readonly task: TaskView
  readonly received: ReadonlyArray<{ readonly taskId: string }>
  readonly known: ReadonlyArray<
    Pick<TaskView, "taskId" | "settlement" | "currentRevision">
  >
}) {
  return Effect.gen(function* () {
    const received = new Set(input.received.map((result) => result.taskId))
    const known = new Map(input.known.map((task) => [task.taskId, task]))
    const queries = yield* TaskQueryService
    return yield* Effect.filter(
      input.task.dependsOn
        .map((dependency) => dependency.taskId)
        .filter((taskId) => !received.has(taskId)),
      (taskId) =>
        Effect.gen(function* () {
          const held = known.get(taskId)
          if (held !== undefined) return !settledTask(held)
          const read = yield* queries.getTask(taskId)
          return Option.isNone(read) || !settledTask(read.value)
        }),
    )
  })
}

function declaringPluginOptions(task: TaskView) {
  return Effect.gen(function* () {
    const pluginId =
      task.declaration?.plugin ??
      (task.executor?.kind === "program" && task.executor.saved !== undefined
        ? task.executor.plugin
        : undefined)
    if (pluginId === undefined) return undefined
    const queries = yield* TaskQueryService
    const tenant = yield* taskSpaceTenancyPersonId({
      task,
      ownerBinding: (taskId) => queries.getTaskOwnerBinding(taskId),
    })
    const scope = yield* pluginScopeForSpace({
      spaceId: task.spaceRef.spaceId,
      personId: tenant,
    })
    const { person, plugins } = yield* loadedPluginsForUser(tenant, { scope })
    const plugin = plugins.find((candidate) => candidate.pluginId === pluginId)
    if (plugin === undefined) return undefined
    return (
      applicablePlace(plugin.places, { person, scope })?.options ?? undefined
    )
  })
}

export function buildProgramTaskInput(input: {
  readonly task: TaskView
  readonly dependencyResults: unknown
  readonly triggerEvent?: unknown
}) {
  return Effect.gen(function* () {
    const triggerEvent = Schema.decodeUnknownOption(Schema.NonEmptyString)(
      input.triggerEvent,
    )
    const fired = Option.isSome(triggerEvent)
      ? yield* readFiredTriggerEvent({
          task: input.task,
          ref: triggerEvent.value,
        })
      : Option.none()
    const consumed = new Map<
      string,
      {
        readonly result: NonNullable<
          TaskView["attempts"][number]["dependencyResults"]
        >[number]
        readonly at: number
      }
    >()
    for (const attempt of input.task.attempts)
      if (attempt.settlement?.terminalOutcome?.kind === "succeeded")
        for (const result of attempt.dependencyResults ?? [])
          consumed.set(result.releaseRef, {
            result,
            at: Math.max(
              consumed.get(result.releaseRef)?.at ?? 0,
              Date.parse(attempt.metrics.time.startedAt),
            ),
          })
    const dependencies = yield* Schema.decodeUnknownEffect(
      Schema.Array(TaskDependencyInputSchema),
    )(input.dependencyResults ?? [])
    const facts = yield* taskSendFacts({
      parent: input.task,
      childTaskIds: dependencies.map((dependency) => dependency.taskId),
      conversations: yield* ConversationReader,
    })
    const missed = new Set<string>()
    for (const [releaseRef, held] of consumed)
      if (
        yield* endedCallMissed({
          facts,
          parent: input.task,
          childTaskId: held.result.taskId,
          since: held.at,
        })
      )
        missed.add(releaseRef)
    const previousResults = [...consumed]
      .filter(([releaseRef]) => !missed.has(releaseRef))
      .map(([, held]) => held.result)
    const marks = yield* sentMarksFrom({
      facts,
      parent: input.task,
      childTaskIds: dependencies
        .filter(
          (dependency) =>
            !consumed.has(dependency.releaseRef) ||
            missed.has(dependency.releaseRef),
        )
        .map((dependency) => dependency.taskId),
      taskQueries: yield* TaskQueryService,
    })
    const tasks = facts.tasks
    const running = yield* runningDependencies({
      task: input.task,
      received: dependencies,
      known: tasks,
    })
    const creatorOf = (child: (typeof tasks)[number]) => {
      const actorAttemptId = child.origin.metadata?.["actorAttemptId"]
      return tasks.find((task) =>
        task.attempts.some(
          (attempt) =>
            attempt.attemptId === actorAttemptId ||
            attempt.execution.attemptRef.attemptId === actorAttemptId,
        ),
      )
    }
    const asked = new Set(
      tasks.flatMap((child) => {
        if (!marks.has(child.taskId)) return []
        const creator = creatorOf(child)
        return typedByPerson(child.origin) ||
          (creator !== undefined && typedByPerson(creator.origin))
          ? [child.taskId]
          : []
      }),
    )
    let inlineBytes = 0
    const results = (yield* dependencyResultTexts({
      task: input.task,
      dependencies,
    })).map(({ dependency, evaluated, text, values, hostRaised }) => {
      const bytes = new TextEncoder().encode(text).byteLength
      const escapedBytes = programInputResultBytes(text)
      const inline =
        inlineBytes + escapedBytes <= DEPENDENCY_RESULT_INLINE_BYTES
      if (inline) inlineBytes += escapedBytes
      const entry: Types.Mutable<ProgramDependencyResult> = {
        taskId: dependency.taskId,
        releaseRef: dependency.releaseRef,
        settlementRef: dependency.settlementRef,
        outcome: evaluated.outcome,
        result: inline
          ? { kind: "inline" as const, text }
          : {
              kind: "reference" as const,
              releaseRef: dependency.releaseRef,
              bytes,
            },
        values: values.map((value) => ({
          name: value.name,
          bytes: value.bytes,
        })),
      }
      const sent = marks.get(dependency.taskId)
      if (sent !== undefined) entry.sent = sent
      if (asked.has(dependency.taskId)) entry.asked = true
      if (hostRaised === true) entry.hostRaised = true
      return entry
    })
    const programInput: Types.Mutable<
      Schema.Schema.Type<typeof ProgramTaskInputSchema>
    > = {
      taskId: input.task.taskId,
      goalRef: input.task.goalRef,
      goal: input.task.goalContent,
      dependencyResults: results,
      previousResults,
      running,
      inWorkspace: (yield* openWorkspaceChildren({
        database: yield* SqliteGatewayDatabase,
        tasks: yield* TaskQueryService,
        parentTaskId: input.task.taskId,
      })).map((child) => child.taskId),
    }
    const options = yield* declaringPluginOptions(input.task)
    if (options !== undefined)
      programInput.options =
        yield* Schema.decodeUnknownEffect(ProgramOptionsSchema)(options)
    if (Option.isSome(fired)) {
      const trigger: Types.Mutable<
        Schema.Schema.Type<typeof ProgramTriggerInputSchema>
      > = {
        key: fired.value.trigger.key,
        label: fired.value.trigger.label,
        event: fired.value.event,
      }
      if (fired.value.event.kind === "source") {
        const account = yield* deliverySenderAccount({
          personId: input.task.identity.personId,
          spaceId: input.task.spaceRef.spaceId,
          event: fired.value.event,
        })
        trigger.sender = Option.match(account, {
          onNone: () => ({ linked: false }),
          onSome: (sender) => ({
            linked: true,
            author: sender.personId === input.task.identity.personId,
          }),
        })
      }
      programInput.trigger = trigger
    }
    return yield* Schema.decodeUnknownEffect(ProgramTaskInputSchema)(
      programInput,
    )
  })
}

export function prepareProgramTaskStart(input: {
  readonly task: TaskView
  readonly start: AttemptStartInput
  readonly webAccess: EffectiveWebAccess
}) {
  return Effect.gen(function* () {
    const program = yield* Schema.decodeUnknownEffect(TaskProgramSchema)(
      input.task.executor,
    )
    const taskInput = yield* buildProgramTaskInput({
      task: input.task,
      dependencyResults: input.start.input.dependencyResults,
      triggerEvent: input.start.input.triggerEvent,
    })
    const owner = yield* (yield* TaskQueryService).getTaskOwnerBinding(
      input.task.taskId,
    )
    if (!owner)
      return yield* Effect.fail(
        new Error("A program Task runs only under its root Task's owner."),
      )
    const runtime = yield* resolveTaskRuntimeContext({
      task: input.task,
      ownerPrincipal: owner.ownerPrincipal,
      resolve: (yield* SpaceRuntimeContextMap).resolve,
    })
    const executorId = executionSurfaceExecutorId({
      plan: runtime.plan,
      surfaceId: selectedSpaceExecutionSurfaceId(runtime),
    })
    if (executorId === null)
      return yield* Effect.fail(
        new Error(
          program.language === "shell"
            ? "A shell Task runs its command with Code Mode's run(), and its Space has no Code Mode program runtime."
            : "The Task's Space has no program runtime to run its program.",
        ),
      )
    const pinned = yield* spaceRulesForTask(input.task)
    const policies =
      pinned?.rules.policies ??
      (yield* Schema.decodeUnknownEffect(SpaceRulesPoliciesSchema)(
        runtime.space.space.manifest.policies ?? {},
      ))
    const runOff = shellTaskRunOff({
      executor: program,
      tools: input.task.tools,
      policy: policies.callableAdmission,
    })
    if (runOff !== undefined) return yield* Effect.fail(new Error(runOff))
    if (program.language === "shell")
      return {
        start: yield* Schema.decodeUnknownEffect(
          ResolvedAttemptStartInputSchema,
        )({
          ...input.start,
          provider: { kind: "tool", providerId: executorId },
          input: {
            ...input.start.input,
            workspaceIsolation: null,
            materializedToolProgram: {
              schemaVersion: "materialized-tool-program.v1",
              ...program,
            },
            programTaskInput: taskInput,
            publishedCallables: [],
            programOperations: programOperationsOf([]),
          },
        }),
        language: program.language,
        tools: [],
      }
    const hostCallables = yield* programHostCallables(input.task)
    const agentId = policies.executionDefaults?.agentId
    const settings =
      agentId === undefined
        ? null
        : yield* (yield* AccountSettingsReader).settingsFor(
            input.task.identity.personId,
          )
    const inventory = yield* captureSpaceCallableInventory({
      runtimeContext: runtime,
      publishedCallables: hostCallables,
      policy:
        policies.callableAdmission ?? EMPTY_SPACE_CALLABLE_ADMISSION_POLICY,
      webAccess: input.webAccess,
      transcription: spaceOffersTranscription({
        dictation:
          agentId === undefined
            ? undefined
            : settings?.agents?.[agentId]?.dictation,
        sources: runtime.pluginRuntimeSources,
      }),
      images: spaceOffersImages({
        images:
          agentId === undefined
            ? undefined
            : settings?.agents?.[agentId]?.images,
        sources: runtime.pluginRuntimeSources,
      }),
    })
    const off = (entry: (typeof inventory.policy.entries)[number]) =>
      callableAdmissionExposure({ entry, codeMode: true }) === "off"
    const enabled = inventory.policy.entries.filter((entry) => !off(entry))
    const turnedOff = new Set(
      inventory.policy.entries.filter(off).map((entry) => entry.address),
    )
    const callables = [
      ...new Map(
        hostCallables
          .filter(
            (callable) =>
              !turnedOff.has(callable.address) &&
              taskToolsAllow(input.task.tools, callable.address),
          )
          .map((callable) => [callable.address, callable]),
      ).values(),
    ]
    const operations = enabled
      .filter((entry) => entry.source.group === "program_runtime")
      .map((entry) => entry.address)
      .filter((address) => taskToolsAllow(input.task.tools, address))
    const startInput: AttemptStartInput["input"] = {
      ...input.start.input,
      workspaceIsolation: null,
      materializedToolProgram: {
        schemaVersion: "materialized-tool-program.v1",
        ...program,
      },
      programTaskInput: taskInput,
      publishedCallables: callables,
      programOperations: programOperationsOf(operations),
    }
    return {
      start: yield* Schema.decodeUnknownEffect(ResolvedAttemptStartInputSchema)(
        {
          ...input.start,
          provider: { kind: "tool", providerId: executorId },
          input: startInput,
        },
      ),
      language: program.language,
      tools: [...callables.map((callable) => callable.address), ...operations],
    }
  })
}
