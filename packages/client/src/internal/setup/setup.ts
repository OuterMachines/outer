import {
  Action,
  Resource,
  type ResourceObserverPublisher,
} from "@outer/constellation"
import {
  SpaceExecutionDefaultsSchema,
  type ExecutionSelectionTuple,
} from "@outer/gate/contracts/execution-selection"
import type { SpaceExecutionSetup } from "@outer/gate/contracts/space-messages"
import {
  type UserSetupState,
  UserSetupStateSchema,
  type UserSetupStateUpdateCommand,
  UserSetupStateUpdateCommandSchema,
} from "@outer/gate/contracts/user-setup"
import { Context, Effect, Queue, Result, Schema, Scope } from "effect"
import { OuterClientSpaceNavigation } from "#internal/space-navigation"

import {
  publishIdleSignInWatch,
  type SignInChanges,
  watchDeviceCodeSignIn,
} from "#internal/device-code-watch"

import {
  OuterClientSetupUnavailable,
  OUTER_SETUP_FLOW_VERSION,
  SetupGateStateSchema,
  SetupSpaceIdentityPatchSchema,
  type SetupMainCommand,
  SetupMainCommandSchema,
  type SetupMainSpace,
  SetupMainSpaceSchema,
  type SetupProcessorsCommand,
  SetupProcessorsCommandSchema,
  type SetupProcessorsSnapshot,
  SetupProcessorsSnapshotSchema,
  type SetupSignIn,
  type SetupSignInCommand,
  SetupSignInCommandSchema,
  SetupSignInSchema,
} from "#internal/setup-contract"

export interface OuterClientSetupService {
  readonly signInChanges?: SignInChanges
  readonly observeState: (input: {
    readonly publish: ResourceObserverPublisher<
      typeof SetupGateStateSchema.Encoded
    >
    readonly openArrivedMain: (slug: string) => Effect.Effect<void>
  }) => Effect.Effect<void, OuterClientSetupUnavailable, Scope.Scope>
  readonly updateState: (
    command: UserSetupStateUpdateCommand,
  ) => Effect.Effect<UserSetupState, OuterClientSetupUnavailable>
  readonly processors: (
    command: SetupProcessorsCommand,
  ) => Effect.Effect<SetupProcessorsSnapshot, OuterClientSetupUnavailable>
  readonly processorChanges: Effect.Effect<
    Queue.Dequeue<void>,
    never,
    Scope.Scope
  >
  readonly main: (
    command: SetupMainCommand,
  ) => Effect.Effect<SetupMainSpace, OuterClientSetupUnavailable>
  readonly signIn: (
    command: SetupSignInCommand,
  ) => Effect.Effect<SetupSignIn, OuterClientSetupUnavailable>
}

export class OuterClientSetup extends Context.Service<
  OuterClientSetup,
  OuterClientSetupService
>()("@outer/client/internal/OuterClientSetup") {}

const VersionInputSchema = Schema.Struct({ version: Schema.Literal(1) })

type ExecutionChoice = SpaceExecutionSetup["choices"][number]

export function setupExecution(
  choice: ExecutionChoice,
  previous?: ExecutionSelectionTuple,
): ExecutionSelectionTuple | undefined {
  if (!choice.available || !choice.modelRouteRef) return undefined
  return {
    processorId: choice.processorId,
    modelRouteRef: choice.modelRouteRef,
    reasoning:
      previous?.reasoning.kind === "set" &&
      choice.variants?.includes(previous.reasoning.value)
        ? previous.reasoning
        : { kind: "omit" },
    speed:
      previous?.speed.kind === "service_tier" &&
      choice.speedTiers?.includes(previous.speed.serviceTierId)
        ? previous.speed
        : { kind: "standard" },
    ...(choice.agentId === undefined ? {} : { agentId: choice.agentId }),
  }
}

export const OuterSetupStateResource = Resource.define({
  id: "outer.setup.state",
  input: VersionInputSchema,
  value: SetupGateStateSchema,
  failure: OuterClientSetupUnavailable,
  requires: [OuterClientSetup, OuterClientSpaceNavigation] as const,
  key: { codec: Schema.Literal("user"), select: () => "user" as const },
  mode: "observer",
  refreshOn: "none",
  acquire: (input: {
    readonly input: typeof VersionInputSchema.Type
    readonly key: "user"
    readonly publish: ResourceObserverPublisher<
      typeof SetupGateStateSchema.Encoded
    >
  }): Effect.Effect<
    void,
    OuterClientSetupUnavailable,
    OuterClientSetup | OuterClientSpaceNavigation | Scope.Scope
  > =>
    Effect.gen(function* () {
      const setup = yield* OuterClientSetup
      const navigation = yield* OuterClientSpaceNavigation
      yield* setup.observeState({
        publish: input.publish,
        openArrivedMain: (slug) =>
          navigation.openSpace(slug, { replace: true }),
      })
    }),
})

const CHANGES_SETTLE = "100 millis"

const SetupProcessorsInputSchema = Schema.Struct({
  version: Schema.Literal(1),
  attempt: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
})

const observeSetupProcessors = (input: {
  readonly read: Effect.Effect<
    SetupProcessorsSnapshot,
    OuterClientSetupUnavailable
  >
  readonly changes: Queue.Dequeue<void>
  readonly publish: ResourceObserverPublisher<
    typeof SetupProcessorsSnapshotSchema.Encoded
  >
}) =>
  Effect.gen(function* () {
    let initialized = false
    let reconnecting = false
    let failures = 0
    while (true) {
      const result = yield* Effect.result(input.read)
      if (Result.isFailure(result)) {
        if (result.failure.reason !== "setup-unavailable")
          return yield* Effect.fail(result.failure)
        if (initialized && !reconnecting) {
          reconnecting = true
          yield* input.publish.reconnecting
        }
        failures += 1
        yield* Effect.sleep(
          Math.min(250 * 2 ** Math.min(failures - 1, 5), 5_000),
        )
        continue
      }
      failures = 0
      const snapshot = result.success
      if (!initialized) {
        initialized = true
        yield* input.publish.initial(snapshot)
        yield* input.publish.drain
        if (!snapshot.plugins) return yield* Effect.never
      } else if (reconnecting) {
        reconnecting = false
        yield* input.publish.replay(snapshot)
        yield* input.publish.drain
      } else yield* input.publish.live(snapshot)
      yield* Queue.take(input.changes)
      yield* Effect.sleep(CHANGES_SETTLE)
      yield* Queue.clear(input.changes)
    }
  })

export const OuterSetupProcessorsResource = Resource.define({
  id: "outer.setup.processors",
  input: SetupProcessorsInputSchema,
  value: SetupProcessorsSnapshotSchema,
  failure: OuterClientSetupUnavailable,
  requires: [OuterClientSetup] as const,
  key: {
    codec: Schema.String,
    select: ({ attempt }) => `user:${attempt ?? 0}`,
  },
  mode: "observer",
  refreshOn: "none",
  acquire: (input: {
    readonly input: typeof SetupProcessorsInputSchema.Type
    readonly key: string
    readonly publish: ResourceObserverPublisher<
      typeof SetupProcessorsSnapshotSchema.Encoded
    >
  }): Effect.Effect<
    void,
    OuterClientSetupUnavailable,
    OuterClientSetup | Scope.Scope
  > =>
    Effect.gen(function* () {
      const setup = yield* OuterClientSetup
      return yield* observeSetupProcessors({
        read: Effect.suspend(() => setup.processors({ kind: "processors" })),
        changes: yield* setup.processorChanges,
        publish: input.publish,
      })
    }),
})

export const OuterSetupMainResource = Resource.define({
  id: "outer.setup.main",
  input: Schema.Struct({
    version: Schema.Literal(1),
    refreshKey: Schema.optional(Schema.String),
    identityOnly: Schema.optional(Schema.Literal(true)),
    models: Schema.optional(Schema.Literal("all")),
  }),
  value: SetupMainSpaceSchema,
  failure: OuterClientSetupUnavailable,
  requires: [OuterClientSetup] as const,
  key: {
    codec: Schema.String,
    select: (input) =>
      `${input.refreshKey ?? "user"}${input.identityOnly ? ":identity" : ""}${input.models === undefined ? "" : `:models=${input.models}`}`,
  },
  mode: "request",
  refreshOn: "none",
  acquire: ({
    input,
  }: {
    readonly input: {
      readonly identityOnly?: true | undefined
      readonly models?: "all" | undefined
    }
    readonly key: string
  }): Effect.Effect<
    typeof SetupMainSpaceSchema.Type,
    OuterClientSetupUnavailable,
    OuterClientSetup | Scope.Scope
  > =>
    Effect.gen(function* () {
      yield* Scope.Scope
      const setup = yield* OuterClientSetup
      return yield* setup.main(
        input.identityOnly
          ? { kind: "main", includeModels: false }
          : input.models === undefined
            ? { kind: "main" }
            : { kind: "main", models: input.models },
      )
    }),
})

const setupSignInPollIsTransient = (failure: OuterClientSetupUnavailable) =>
  failure.reason === "setup-unavailable"

const SetupSignInWatchInputSchema = Schema.Struct({
  providerId: Schema.NullOr(Schema.NonEmptyString),
  loginId: Schema.NullOr(Schema.NonEmptyString),
  expiresAt: Schema.NullOr(Schema.String),
})
export type SetupSignInWatchInput = typeof SetupSignInWatchInputSchema.Type

export const SetupSignInWatchResource = Resource.define({
  id: "outer.setup.sign-in-watch",
  input: SetupSignInWatchInputSchema,
  value: Schema.NullOr(SetupSignInSchema),
  failure: OuterClientSetupUnavailable,
  requires: [OuterClientSetup] as const,
  key: {
    codec: Schema.String,
    select: ({ providerId, loginId }) =>
      providerId === null || loginId === null
        ? "idle"
        : JSON.stringify([providerId, loginId]),
  },
  mode: "observer",
  refreshOn: "none",
  acquire: (input: {
    readonly input: SetupSignInWatchInput
    readonly key: string
    readonly publish: ResourceObserverPublisher<
      typeof SetupSignInSchema.Encoded | null
    >
  }): Effect.Effect<
    void,
    OuterClientSetupUnavailable,
    OuterClientSetup | Scope.Scope
  > =>
    Effect.gen(function* () {
      const setup = yield* OuterClientSetup
      const { providerId, loginId } = input.input
      if (providerId === null || loginId === null)
        return yield* publishIdleSignInWatch(input.publish, null)
      return yield* watchDeviceCodeSignIn<
        SetupSignIn | null,
        OuterClientSetupUnavailable,
        never
      >({
        poll: setup.signIn({ kind: "poll_sign_in", providerId, loginId }),
        waiting: (value) => value?.step?.state === "authorize",
        transient: setupSignInPollIsTransient,
        pending: null,
        expiresAt: input.input.expiresAt,
        publish: input.publish,
        changes: setup.signInChanges,
      })
    }),
})

const SetupActionFailureSchema = Schema.Struct({
  version: Schema.Literal(1),
  _tag: Schema.Literal("setup-failure"),
  message: Schema.NullOr(Schema.String),
  redacted: Schema.Literal(true),
})

const actionFailure = (failure: OuterClientSetupUnavailable) =>
  ({
    version: 1,
    _tag: "setup-failure",
    message: failure.message,
    redacted: true,
  }) as const

const presentation = (fallback: string) => ({
  codec: Schema.Struct({ label: Schema.String }),
  map: (failure: typeof SetupActionFailureSchema.Type) => ({
    label: failure.message ?? fallback,
  }),
})

const diagnostics = {
  codec: Schema.Struct({ redacted: Schema.Literal(true) }),
  map: () => ({ redacted: true as const }),
}

export const SetupStateAction = Action.define({
  id: "setup.state.update",
  input: Schema.Struct({
    version: Schema.Literal(1),
    command: UserSetupStateUpdateCommandSchema,
  }),
  success: UserSetupStateSchema,
  failure: SetupActionFailureSchema,
  requires: [OuterClientSetup],
  concurrency: { policy: "serialize" },
  diagnostics,
  failurePresentation: presentation("Setup could not be saved."),
  run: ({ input }) =>
    Effect.flatMap(OuterClientSetup, (setup) =>
      setup.updateState(input.command).pipe(Effect.mapError(actionFailure)),
    ),
})

export const SetupProcessorsAction = Action.define({
  id: "setup.processors.update",
  input: SetupProcessorsCommandSchema,
  success: SetupProcessorsSnapshotSchema,
  failure: SetupActionFailureSchema,
  requires: [OuterClientSetup],
  concurrency: { policy: "serialize" },
  diagnostics,
  failurePresentation: presentation("The agent could not be updated."),
  run: ({ input }) =>
    Effect.flatMap(OuterClientSetup, (setup) =>
      setup.processors(input).pipe(Effect.mapError(actionFailure)),
    ),
})

export const SetupMainAction = Action.define({
  id: "setup.main.update",
  input: SetupMainCommandSchema,
  success: SetupMainSpaceSchema,
  failure: SetupActionFailureSchema,
  requires: [OuterClientSetup],
  concurrency: { policy: "serialize" },
  diagnostics,
  failurePresentation: presentation("Your changes could not be saved."),
  run: ({ input }) =>
    Effect.flatMap(OuterClientSetup, (setup) =>
      setup.main(input).pipe(Effect.mapError(actionFailure)),
    ),
})

const SetupConversationCompleteInputSchema = Schema.Struct({
  personName: Schema.optional(Schema.NonEmptyString),
  patch: SetupSpaceIdentityPatchSchema,
  defaults: Schema.optional(SpaceExecutionDefaultsSchema),
  dictationServiceId: Schema.optional(Schema.NullOr(Schema.NonEmptyString)),
})

const completeConversationSetup = (
  input: typeof SetupConversationCompleteInputSchema.Type,
  openSpace: (slug: string) => Effect.Effect<void> = () => Effect.void,
) =>
  Effect.gen(function* () {
    const setup = yield* OuterClientSetup
    if (input.personName !== undefined)
      yield* setup.main({ kind: "set_person_name", name: input.personName })
    const main = yield* setup.main({ kind: "main", includeModels: false })
    yield* setup.main({
      kind: "save_main",
      includeModels: false,
      slug: main.slug,
      patch: input.patch,
    })
    if (input.defaults)
      yield* setup.main({
        kind: "set_main_defaults",
        slug: main.slug,
        defaults: input.defaults,
      })
    const completed = yield* setup.updateState({
      kind: "complete",
      flowVersion: OUTER_SETUP_FLOW_VERSION,
    })
    yield* openSpace(main.slug)
    if (input.dictationServiceId !== undefined)
      yield* setup
        .main({
          kind: "set_agent_dictation",
          service: input.dictationServiceId,
        })
        .pipe(Effect.ignore)
    return completed
  })

export const SetupConversationCompleteAction = Action.define({
  id: "setup.conversation.complete",
  input: SetupConversationCompleteInputSchema,
  success: UserSetupStateSchema,
  failure: SetupActionFailureSchema,
  requires: [OuterClientSetup, OuterClientSpaceNavigation],
  concurrency: { policy: "serialize" },
  diagnostics,
  failurePresentation: presentation("Your bot could not be created."),
  run: ({ input }) =>
    Effect.gen(function* () {
      const navigation = yield* OuterClientSpaceNavigation
      return yield* completeConversationSetup(input, (slug) =>
        navigation.openSpace(slug, { replace: true }),
      )
    }).pipe(Effect.mapError(actionFailure)),
})

export const MAIN_DEFAULT_NAME = "Main"

export const SetupSignInAction = Action.define({
  id: "setup.sign-in.update",
  input: SetupSignInCommandSchema,
  success: SetupSignInSchema,
  failure: SetupActionFailureSchema,
  requires: [OuterClientSetup],
  concurrency: { policy: "replace" },
  diagnostics,
  failurePresentation: presentation("Sign-in could not continue."),
  run: ({ input }) =>
    Effect.flatMap(OuterClientSetup, (setup) =>
      setup.signIn(input).pipe(Effect.mapError(actionFailure)),
    ),
})
