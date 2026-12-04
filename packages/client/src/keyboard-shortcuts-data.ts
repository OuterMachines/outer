import {
  Action,
  Resource,
  type ResourceObserverPublisher,
} from "@outer/constellation"
import {
  Context,
  Effect,
  Fiber,
  Layer,
  Schema,
  Semaphore,
  type Scope,
} from "effect"

import { GatewayClientKeybindingsSchema } from "#internal/command-keymap-rules"
import type { ClientGatewayFetch } from "#internal/gateway-request"

export const KeyboardShortcutRuleSchema = Schema.Struct({
  key: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64)),
  command: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64)),
  when: Schema.optional(Schema.String),
})
export type KeyboardShortcutRule = typeof KeyboardShortcutRuleSchema.Type

export const KeyboardShortcutsSchema = Schema.Struct({
  platform: Schema.String,
  rules: Schema.Array(KeyboardShortcutRuleSchema),
})
export type KeyboardShortcuts = typeof KeyboardShortcutsSchema.Type

export const OuterClientKeyboardShortcutsUnavailable = Schema.TaggedStruct(
  "OuterClientKeyboardShortcutsUnavailable",
  {
    version: Schema.Literal(1),
    reason: Schema.Literals(["keyboard-shortcuts-unavailable"]),
    redacted: Schema.Literal(true),
  },
)
export type OuterClientKeyboardShortcutsUnavailable =
  typeof OuterClientKeyboardShortcutsUnavailable.Type

export const keyboardShortcutsUnavailable =
  (): OuterClientKeyboardShortcutsUnavailable => ({
    _tag: "OuterClientKeyboardShortcutsUnavailable",
    version: 1,
    reason: "keyboard-shortcuts-unavailable",
    redacted: true,
  })

export interface OuterClientKeyboardShortcutsService {
  readonly observe: (input: {
    readonly publish: ResourceObserverPublisher<KeyboardShortcuts>
  }) => Effect.Effect<
    void,
    OuterClientKeyboardShortcutsUnavailable,
    Scope.Scope
  >
  readonly set: (input: {
    readonly rules: ReadonlyArray<KeyboardShortcutRule>
  }) => Effect.Effect<void, OuterClientKeyboardShortcutsUnavailable>
  readonly reset: (input: {
    readonly commands: ReadonlyArray<string>
  }) => Effect.Effect<void, OuterClientKeyboardShortcutsUnavailable>
}

export class OuterClientKeyboardShortcuts extends Context.Service<
  OuterClientKeyboardShortcuts,
  OuterClientKeyboardShortcutsService
>()("@outer/client/internal/OuterClientKeyboardShortcuts") {}

export const OuterKeyboardShortcutsResourceInputSchema = Schema.Struct({
  version: Schema.Literal(1),
})

const KEYBOARD_SHORTCUTS_KEY = "keyboard-shortcuts" as const

export const OuterKeyboardShortcutsResource = Resource.define({
  id: "outer.keyboard-shortcuts",
  input: OuterKeyboardShortcutsResourceInputSchema,
  value: KeyboardShortcutsSchema,
  failure: OuterClientKeyboardShortcutsUnavailable,
  requires: [OuterClientKeyboardShortcuts] as const,
  key: {
    codec: Schema.Literal(KEYBOARD_SHORTCUTS_KEY),
    select: () => KEYBOARD_SHORTCUTS_KEY,
  },
  mode: "observer",
  refreshOn: "none",
  acquire: (input: {
    readonly input: typeof OuterKeyboardShortcutsResourceInputSchema.Type
    readonly key: typeof KEYBOARD_SHORTCUTS_KEY
    readonly publish: ResourceObserverPublisher<KeyboardShortcuts>
  }): Effect.Effect<
    void,
    OuterClientKeyboardShortcutsUnavailable,
    OuterClientKeyboardShortcuts | Scope.Scope
  > =>
    Effect.gen(function* () {
      const shortcuts = yield* OuterClientKeyboardShortcuts
      yield* shortcuts.observe({ publish: input.publish })
    }),
})

const KeyboardShortcutsChangeSuccessSchema = Schema.Struct({
  version: Schema.Literal(1),
})
const KeyboardShortcutsChangeFailureSchema = Schema.Struct({
  version: Schema.Literal(1),
  _tag: Schema.Literal("keyboard-shortcuts-change-failure"),
  reason: Schema.Literals(["keyboard-shortcuts-unavailable"]),
  redacted: Schema.Literal(true),
})

const changeFailure = (failure: OuterClientKeyboardShortcutsUnavailable) =>
  ({
    version: 1,
    _tag: "keyboard-shortcuts-change-failure",
    reason: failure.reason,
    redacted: true,
  }) as const

export const KeyboardShortcutsSetAction = Action.define({
  id: "keyboard-shortcuts.set",
  input: Schema.Struct({
    version: Schema.Literal(1),
    rules: Schema.Array(KeyboardShortcutRuleSchema),
  }),
  success: KeyboardShortcutsChangeSuccessSchema,
  failure: KeyboardShortcutsChangeFailureSchema,
  requires: [OuterClientKeyboardShortcuts],
  concurrency: { policy: "serialize" },
  diagnostics: {
    codec: Schema.Struct({ redacted: Schema.Literal(true) }),
    map: () => ({ redacted: true }),
  },
  failurePresentation: {
    codec: Schema.Struct({ label: Schema.String }),
    map: () => ({ label: "The shortcut could not be saved." }),
  },
  run: ({ input }) =>
    Effect.gen(function* () {
      const shortcuts = yield* OuterClientKeyboardShortcuts
      yield* shortcuts
        .set({ rules: input.rules })
        .pipe(Effect.mapError(changeFailure))
      return { version: 1 as const }
    }),
})

export const KeyboardShortcutsResetAction = Action.define({
  id: "keyboard-shortcuts.reset",
  input: Schema.Struct({
    version: Schema.Literal(1),
    commands: Schema.Array(Schema.String),
  }),
  success: KeyboardShortcutsChangeSuccessSchema,
  failure: KeyboardShortcutsChangeFailureSchema,
  requires: [OuterClientKeyboardShortcuts],
  concurrency: { policy: "serialize" },
  diagnostics: {
    codec: Schema.Struct({ redacted: Schema.Literal(true) }),
    map: () => ({ redacted: true }),
  },
  failurePresentation: {
    codec: Schema.Struct({ label: Schema.String }),
    map: () => ({ label: "The shortcuts could not be reset." }),
  },
  run: ({ input }) =>
    Effect.gen(function* () {
      const shortcuts = yield* OuterClientKeyboardShortcuts
      yield* shortcuts
        .reset({ commands: input.commands })
        .pipe(Effect.mapError(changeFailure))
      return { version: 1 as const }
    }),
})

export const KeyboardShortcutsCommandSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("read") }),
  Schema.Struct({
    kind: Schema.Literal("set"),
    rules: Schema.Array(KeyboardShortcutRuleSchema),
  }),
  Schema.Struct({
    kind: Schema.Literal("reset"),
    commands: Schema.Array(Schema.String),
  }),
])
export type KeyboardShortcutsCommand =
  typeof KeyboardShortcutsCommandSchema.Type
export const KeyboardShortcutsResultSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("success"),
    shortcuts: KeyboardShortcutsSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("failed"),
    failure: OuterClientKeyboardShortcutsUnavailable,
  }),
])
export type KeyboardShortcutsResult = typeof KeyboardShortcutsResultSchema.Type

export const makeKeyboardShortcutsLayer = (input: {
  readonly invoke: (
    command: KeyboardShortcutsCommand,
  ) => Promise<KeyboardShortcutsResult>
  readonly onChange: (shortcuts: KeyboardShortcuts) => void
}) =>
  Layer.effect(
    OuterClientKeyboardShortcuts,
    Effect.gen(function* () {
      const semaphore = yield* Semaphore.make(1)
      const subscribers = new Set<
        ResourceObserverPublisher<KeyboardShortcuts>
      >()
      const request = (command: KeyboardShortcutsCommand) =>
        Effect.tryPromise(() => input.invoke(command)).pipe(
          Effect.timeout("30 seconds"),
          Effect.flatMap(
            Schema.decodeUnknownEffect(KeyboardShortcutsResultSchema),
          ),
          Effect.mapError(() => keyboardShortcutsUnavailable()),
          Effect.flatMap((result) =>
            result.kind === "success"
              ? Effect.succeed(result.shortcuts)
              : Effect.fail(result.failure),
          ),
        )
      const change = (command: KeyboardShortcutsCommand) =>
        semaphore
          .withPermit(
            Effect.gen(function* () {
              const shortcuts = yield* request(command)
              input.onChange(shortcuts)
              yield* Effect.forEach(
                subscribers,
                (subscriber) => subscriber.live(shortcuts),
                { discard: true },
              )
            }),
          )
          .pipe(
            Effect.forkDetach({ startImmediately: true }),
            Effect.flatMap(Fiber.join),
          )
      return {
        observe: ({ publish }) =>
          Effect.gen(function* () {
            yield* semaphore.withPermit(
              Effect.gen(function* () {
                const shortcuts = yield* request({ kind: "read" })
                yield* publish.initial(shortcuts)
                yield* publish.drain
                subscribers.add(publish)
                yield* Effect.addFinalizer(() =>
                  Effect.sync(() => {
                    subscribers.delete(publish)
                  }),
                )
              }),
            )
            yield* Effect.never
          }),
        set: ({ rules }) => change({ kind: "set", rules }),
        reset: ({ commands }) => change({ kind: "reset", commands }),
      }
    }),
  )

const keybindingsPath = "/gateway/v1/internal/users/me/keybindings"

const KeybindingsResponseSchema = Schema.Struct({
  ok: Schema.Literal(true),
  data: GatewayClientKeybindingsSchema,
})

export const makeKeyboardShortcutsGatewayCommand =
  (input: {
    readonly request: ClientGatewayFetch
    readonly platform: Effect.Effect<string>
  }) =>
  (value: KeyboardShortcutsCommand): Effect.Effect<KeyboardShortcutsResult> =>
    Effect.gen(function* () {
      const command = yield* Schema.decodeUnknownEffect(
        KeyboardShortcutsCommandSchema,
        { onExcessProperty: "error" },
      )(value)
      const send = (
        method: "GET" | "POST" | "DELETE",
        body?: Record<string, string>,
      ) =>
        Effect.tryPromise((signal) =>
          input.request({
            method,
            path: keybindingsPath,
            ...(body === undefined ? {} : { body }),
            signal,
          }),
        ).pipe(
          Effect.filterOrFail(
            (response) => response.status >= 200 && response.status < 300,
          ),
          Effect.flatMap((response) =>
            Schema.decodeUnknownEffect(KeybindingsResponseSchema)(
              response.body,
            ),
          ),
          Effect.mapError(() => keyboardShortcutsUnavailable()),
        )
      const writes: ReadonlyArray<ReturnType<typeof send>> =
        command.kind === "set"
          ? command.rules.map((rule) =>
              send("POST", {
                key: rule.key,
                command: rule.command,
                ...(rule.when === undefined ? {} : { when: rule.when }),
              }),
            )
          : command.kind === "reset"
            ? command.commands.map((reset) =>
                send("DELETE", { command: reset }),
              )
            : []
      const written = yield* Effect.all(writes, { concurrency: 1 })
      const state = written.at(-1) ?? (yield* send("GET"))
      return {
        kind: "success" as const,
        shortcuts: {
          platform: yield* input.platform,
          rules: state.data.rules,
        },
      }
    }).pipe(
      Effect.timeout("25 seconds"),
      Effect.catch(() =>
        Effect.succeed({
          kind: "failed" as const,
          failure: keyboardShortcutsUnavailable(),
        }),
      ),
    )
