import type { GatewayRecord } from "@outer/gate/contracts/common"
import type {
  GatewayJsonObject,
  GatewayJsonValue,
} from "@outer/gate/contracts/common"
import {
  type HookedToolCall,
  TOOL_CALL_AFTER_EVENT,
  TOOL_CALL_BEFORE_EVENT,
  ToolCallAfterAnswerSchema,
  ToolCallBeforeAnswerSchema,
  type ToolCallHookPhase,
} from "@outer/gate/contracts/tool-call-hooks"
import type {
  RunnerToolCallHookPayload,
  RunnerToolCallHookResult,
} from "@outer/services/sandbox"
import { encodeCanonicalJson } from "@outer/utils/canonical-json"
import { Cause, Effect, Option, Schema } from "effect"
import {
  CONVERSATION_TOOL_CALL_HOOK,
  conversationToolCallHookKind,
} from "#outer/conversation/conversation-kinds"
import { ConversationReader } from "#outer/conversation/conversation-reader"
import { DISK_FULL_REASON, diskIsFull } from "#outer/database/disk-full"
import { Journal } from "#outer/journal/journal"
import { PasswordVault } from "#outer/passwords/vault-service"
import { LoadedPluginsBinding } from "#outer/plugins/loaded-plugins-service"
import { applicablePlace } from "#outer/plugins/plugin-scope"
import {
  hasSecretRefs,
  resolvedPluginSettings,
} from "#outer/plugins/plugin-secret-settings"
import { sourceFromLoadedPlugin } from "#outer/plugins/plugin-sources"
import {
  PluginArtifactHost,
  pluginArtifactScopeKey,
} from "#outer/runtime/services/plugin-runtime/artifact-host"
import { PluginAnswerTextRepaired } from "#outer/runtime/services/plugin-runtime/plugin-hosts"
import { SpaceRulesStore } from "#outer/spaces/space-rules"
import { noteAttemptTextRepaired } from "#outer/task/invocation/attempt-text-repairs"
import { OuterTaskRepository } from "#outer/task/persistence/repository"
import { HandleService } from "#outer/handles/service"
import { commitTaskEntry } from "#outer/task/persistence/task-stream"
import * as Crypto from "@outer/utils/crypto"

type ToolCallHookScope = {
  readonly taskId: string
  readonly attemptId: string
  readonly personId: string
}

type BeforeToolCallOutcome = Extract<
  RunnerToolCallHookResult,
  { readonly kind: "unchanged" | "changed" | "refused" }
>

type AfterToolCallOutcome = Extract<
  RunnerToolCallHookResult,
  { readonly kind: "result_unchanged" | "result_changed" | "failed" }
>

type HookPlugin = {
  readonly pluginId: string
  readonly options: Effect.Effect<GatewayJsonObject>
  readonly phases: ReadonlyArray<ToolCallHookPhase>
  readonly ask: (
    event: GatewayRecord,
  ) => Effect.Effect<Schema.Schema.Type<typeof Schema.Unknown>, Error>
}

const decodeOptions = Schema.decodeUnknownOption(
  Schema.Record(Schema.String, Schema.Json),
)

function messageOf(cause: Schema.Schema.Type<typeof Schema.Unknown>) {
  return cause instanceof Error ? cause.message : String(cause)
}

function spaceHooks(input: {
  readonly scope: ToolCallHookScope
  readonly spaceId: string
}) {
  return Effect.gen(function* () {
    const task = yield* (yield* OuterTaskRepository).getTask(input.scope.taskId)
    if (Option.isNone(task))
      return yield* Effect.fail(
        new Error(`The Task ${input.scope.taskId} could not be read.`),
      )
    const rules = yield* (yield* SpaceRulesStore)
      .forTask({
        spaceId: input.spaceId,
        pin: task.value.rules,
        standing: task.value.standing === true,
      })
      .pipe(
        Effect.map((view) => Option.some(view)),
        Effect.catchIf(
          (cause) => cause.code === "rules_missing",
          () => Effect.succeed(Option.none()),
        ),
      )
    const pins = Option.isSome(rules) ? rules.value.file.plugins : []
    const binding = yield* Effect.serviceOption(LoadedPluginsBinding)
    const bound = Option.isSome(binding)
      ? yield* binding.value.poll
      : Option.none()
    if (Option.isNone(bound))
      return pins.length === 0
        ? []
        : yield* Effect.fail(
            new Error("this Space's plugins are not loaded yet"),
          )
    const loaded = bound.value
    const person = input.scope.personId
    const scope = yield* loaded.scopeOf({ spaceId: input.spaceId, person })
    const resolved = yield* loaded.pinsFor({ spaceId: input.spaceId, pins })
    for (const entry of resolved)
      if (
        "reason" in entry &&
        (entry.declaredHooks === null || entry.declaredHooks.length > 0)
      )
        return yield* Effect.fail(
          new Error(
            entry.declaredHooks === null
              ? `plugin ${entry.pluginId} could not be loaded on this computer, so whether it hooks tool calls is unknown: ${entry.message}`
              : `plugin ${entry.pluginId}, which hooks tool calls, could not be loaded on this computer: ${entry.message}`,
          ),
        )
    const host = yield* PluginArtifactHost
    const vault = yield* PasswordVault
    const scopeKey = pluginArtifactScopeKey({
      scope: "user",
      personId: input.scope.personId,
    })
    const plugins: Array<HookPlugin> = []
    for (const plugin of resolved) {
      if (!("artifact" in plugin)) continue
      const phases =
        plugin.artifact.contributions.contributes.toolCallHooks ?? []
      if (phases.length === 0) continue
      const source = sourceFromLoadedPlugin(plugin, { person, scope })
      const place =
        applicablePlace(plugin.places, { person, scope }) ??
        plugin.places[0] ??
        null
      const pinned = place?.options ?? {}
      plugins.push({
        pluginId: plugin.pluginId,
        phases,
        options: (place === null || !hasSecretRefs(pinned)
          ? Effect.succeed(pinned)
          : resolvedPluginSettings({
              pluginId: plugin.pluginId,
              spaceId: place.spaceId,
              settings: pinned,
            })
        ).pipe(
          Effect.map((opened) =>
            Option.getOrElse(decodeOptions(opened), () => ({})),
          ),
          Effect.provideService(PasswordVault, vault),
        ),
        ask: (event) =>
          host.handleEvent({ source, scopeKey, event }).pipe(
            Effect.flatMap((response) =>
              response.ok
                ? Effect.succeed(response.result)
                : Effect.fail(new Error(response.error.message)),
            ),
            Effect.provideService(PluginAnswerTextRepaired, (characters) =>
              noteAttemptTextRepaired(
                input.scope.attemptId,
                "plugin",
                characters,
              ),
            ),
          ),
      })
    }
    return plugins
  })
}

function hooksFor(input: {
  readonly scope: ToolCallHookScope
  readonly phase: ToolCallHookPhase
}) {
  return Effect.gen(function* () {
    const place = yield* (yield* ConversationReader).placeOfTask(
      input.scope.taskId,
    )
    const plugins = yield* spaceHooks({
      scope: input.scope,
      spaceId: place.spaceId,
    })
    return {
      run: plugins.filter((plugin) => plugin.phases.includes(input.phase)),
      afterHooks: plugins.some((plugin) => plugin.phases.includes("after")),
    }
  })
}

function recordHook(input: {
  readonly scope: ToolCallHookScope
  readonly call: HookedToolCall
  readonly pluginId: string
  readonly hook: ToolCallHookPhase
  readonly outcome: "changed" | "refused"
  readonly given: GatewayJsonValue
  readonly left: GatewayJsonValue
}) {
  return Effect.gen(function* () {
    const crypto = yield* Crypto.Crypto
    const place = yield* (yield* ConversationReader).placeOfTask(
      input.scope.taskId,
    )
    const journal = yield* Journal
    yield* commitTaskEntry({
      journal,
      place,
      taskId: input.scope.taskId,
      kind: conversationToolCallHookKind,
      value: {
        taskId: input.scope.taskId,
        attemptId: input.scope.attemptId,
        toolCallId: input.call.toolCallId,
        toolName: input.call.toolName,
        pluginId: input.pluginId,
        hook: input.hook,
        outcome: input.outcome,
      },
      content: [],
      contentObjects: [
        yield* journal.shownContent(input.given),
        yield* journal.shownContent(input.left),
      ],
      idempotencyKey: [
        CONVERSATION_TOOL_CALL_HOOK,
        input.scope.taskId,
        input.scope.attemptId,
        input.call.toolCallId ?? (yield* crypto.randomUUIDv4),
        input.pluginId,
        input.hook,
      ],
      author: { kind: "runtime", personId: input.scope.personId },
    })
  })
}

const sameJson = (left: GatewayJsonValue, right: GatewayJsonValue) =>
  Effect.all([encodeCanonicalJson(left), encodeCanonicalJson(right)]).pipe(
    Effect.map(([leftText, rightText]) => leftText === rightText),
    Effect.orElseSucceed(() => JSON.stringify(left) === JSON.stringify(right)),
  )

function beforeToolCall(input: {
  readonly scope: ToolCallHookScope
  readonly call: HookedToolCall
}) {
  return Effect.gen(function* () {
    const hooks = yield* hooksFor({ scope: input.scope, phase: "before" })
    let call = input.call
    let changed = false
    for (const plugin of hooks.run) {
      const answer = yield* plugin
        .ask({
          kind: TOOL_CALL_BEFORE_EVENT,
          call,
          options: yield* plugin.options,
        })
        .pipe(
          Effect.flatMap(
            Schema.decodeUnknownEffect(ToolCallBeforeAnswerSchema),
          ),
          Effect.result,
        )
      if (answer._tag === "Failure") {
        const message = `Plugin ${plugin.pluginId}'s before hook failed, so the ${call.toolName} call was refused: ${messageOf(answer.failure)}`
        yield* recordHook({
          scope: input.scope,
          call,
          pluginId: plugin.pluginId,
          hook: "before",
          outcome: "refused",
          given: call.input,
          left: { reason: message },
        })
        return { kind: "refused", message } satisfies BeforeToolCallOutcome
      }
      const decided = answer.success
      if (decided.kind === "unchanged") continue
      if (decided.kind === "refused") {
        yield* recordHook({
          scope: input.scope,
          call,
          pluginId: plugin.pluginId,
          hook: "before",
          outcome: "refused",
          given: call.input,
          left: { reason: decided.reason },
        })
        return {
          kind: "refused",
          message: `Plugin ${plugin.pluginId} refused this ${call.toolName} call: ${decided.reason}`,
        } satisfies BeforeToolCallOutcome
      }
      if (yield* sameJson(decided.input, call.input)) continue
      yield* recordHook({
        scope: input.scope,
        call,
        pluginId: plugin.pluginId,
        hook: "before",
        outcome: "changed",
        given: call.input,
        left: decided.input,
      })
      call = { ...call, input: decided.input }
      changed = true
    }
    const handles = yield* Effect.serviceOption(HandleService)
    const handleWork = Option.isSome(handles)
      ? yield* handles.value.hasHookWork(input.scope.taskId)
      : false
    const afterHooks = hooks.afterHooks || handleWork
    const afterHooksRequired = hooks.afterHooks
    return changed
      ? ({
          kind: "changed",
          input: call.input,
          afterHooks,
          afterHooksRequired,
        } satisfies BeforeToolCallOutcome)
      : ({
          kind: "unchanged",
          afterHooks,
          afterHooksRequired,
        } satisfies BeforeToolCallOutcome)
  })
}

function afterToolCall(input: {
  readonly scope: ToolCallHookScope
  readonly call: HookedToolCall
  readonly result: GatewayJsonValue
  readonly acceptTrailers?: boolean | undefined
}) {
  return Effect.gen(function* () {
    const handles = yield* Effect.serviceOption(HandleService)
    if (Option.isSome(handles))
      yield* handles.value.observeToolActivity({
        taskId: input.scope.taskId,
        toolName: input.call.toolName,
        input: input.call.input,
      })
    const hooks = yield* hooksFor({ scope: input.scope, phase: "after" })
    let result = input.result
    let changedBy: string | null = null
    for (const plugin of hooks.run) {
      const answer = yield* plugin
        .ask({
          kind: TOOL_CALL_AFTER_EVENT,
          call: { ...input.call, result },
          options: yield* plugin.options,
        })
        .pipe(
          Effect.flatMap(Schema.decodeUnknownEffect(ToolCallAfterAnswerSchema)),
          Effect.result,
        )
      if (answer._tag === "Failure") {
        const message = `Plugin ${plugin.pluginId}'s after hook failed, so the ${input.call.toolName} call's result was replaced with this error: ${messageOf(answer.failure)}`
        yield* recordHook({
          scope: input.scope,
          call: input.call,
          pluginId: plugin.pluginId,
          hook: "after",
          outcome: "changed",
          given: result,
          left: { error: message },
        })
        return {
          kind: "failed",
          message,
          pluginId: plugin.pluginId,
        } satisfies AfterToolCallOutcome
      }
      const decided = answer.success
      if (
        decided.kind === "unchanged" ||
        (yield* sameJson(decided.result, result))
      )
        continue
      yield* recordHook({
        scope: input.scope,
        call: input.call,
        pluginId: plugin.pluginId,
        hook: "after",
        outcome: "changed",
        given: result,
        left: decided.result,
      })
      result = decided.result
      changedBy = plugin.pluginId
    }
    const trailers =
      Option.isSome(handles) && input.acceptTrailers !== false
        ? yield* handles.value.drainTrailers(
            input.scope.taskId,
            input.call.toolCallId ?? undefined,
          )
        : []
    const trailerField = trailers.length === 0 ? {} : { trailers }
    return changedBy === null
      ? ({
          kind: "result_unchanged",
          ...trailerField,
        } satisfies AfterToolCallOutcome)
      : ({
          kind: "result_changed",
          result,
          pluginId: changedBy,
          ...trailerField,
        } satisfies AfterToolCallOutcome)
  })
}

export function answerToolCallHook(input: {
  readonly scope: ToolCallHookScope
  readonly request: RunnerToolCallHookPayload
}): Effect.Effect<
  RunnerToolCallHookResult,
  never,
  Effect.Services<ReturnType<typeof beforeToolCall>>
> {
  const request = input.request
  const warn = (phase: ToolCallHookPhase, cause: Cause.Cause<Error>) => {
    if (Cause.hasInterruptsOnly(cause)) return Effect.interrupt
    const failure = Cause.squash(cause)
    const reason = diskIsFull(failure) ? DISK_FULL_REASON : messageOf(failure)
    return Effect.logWarning(`tool_call_hooks.${phase}_unavailable`, {
      toolName: request.call.toolName,
      cause: reason,
    }).pipe(Effect.as(reason))
  }
  if (request.phase === "before")
    return beforeToolCall({ scope: input.scope, call: request.call }).pipe(
      Effect.catchCause((cause) =>
        warn("before", cause).pipe(
          Effect.map(
            (reason): RunnerToolCallHookResult => ({
              kind: "refused",
              message: `Outer could not run this Space's tool-call hooks, so the ${request.call.toolName} call was refused: ${reason}`,
            }),
          ),
        ),
      ),
    )
  return afterToolCall({
    scope: input.scope,
    call: request.call,
    result: request.result,
    acceptTrailers: request.acceptTrailers,
  }).pipe(
    Effect.catchCause((cause) =>
      warn("after", cause).pipe(
        Effect.map(
          (reason): RunnerToolCallHookResult => ({
            kind: "failed",
            message: `Outer could not run this Space's tool-call hooks on the ${request.call.toolName} call's result, so it was replaced with this error: ${reason}`,
          }),
        ),
      ),
    ),
  )
}
