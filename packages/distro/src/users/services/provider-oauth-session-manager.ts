import type { PluginModelAccessProviderDefinition } from "@outer/authoring"
import { RECORDS_CHANGED_SIGN_INS_SUBJECT } from "@outer/gate/contracts/runtime-rpc"
import { shownChangeAnnouncer } from "#outer/journal/records-admitted"
import {
  PROVIDER_AUTHORIZATION_SESSION_TTL_MS,
  providerAuthMethodSignsIn,
} from "@outer/gate/contracts/users-auth"
import {
  type CommitIdentity,
  CommitIdentitySchema,
  isCommitIdentity,
} from "@outer/gate/contracts/folder-commits"
import {
  Effect,
  Context as EffectContext,
  Fiber,
  FiberSet,
  Layer,
  Schema,
  type Types,
} from "effect"
import {
  type GatewayProviderAuthCredential,
  GatewayProviderAuthCredentialSchema,
} from "../../gateway/http/types.js"

const OAUTH_SESSION_TTL_MS = PROVIDER_AUTHORIZATION_SESSION_TTL_MS
const OAUTH_SESSION_POLL_WAIT_MS = 20 * 1000

const GatewayProviderAuthStepSchema = Schema.Union([
  Schema.Struct({
    state: Schema.Literals(["prompt", "manual_code"]),
    loginId: Schema.String,
    message: Schema.String,
    placeholder: Schema.optional(Schema.String),
    allowEmpty: Schema.optional(Schema.Boolean),
  }),
  Schema.Struct({
    state: Schema.Literal("select"),
    loginId: Schema.String,
    message: Schema.String,
    options: Schema.Array(
      Schema.Struct({
        id: Schema.String,
        label: Schema.String,
      }),
    ),
  }),
  Schema.Struct({
    state: Schema.Literal("authorize"),
    loginId: Schema.String,
    url: Schema.String,
    instructions: Schema.optional(Schema.String),
    deviceCode: Schema.optional(Schema.String),
    codeInput: Schema.Boolean,
    expiresAt: Schema.optional(Schema.String),
  }),
  Schema.Struct({
    state: Schema.Literal("success"),
  }),
  Schema.Struct({
    state: Schema.Literal("error"),
    message: Schema.String,
  }),
])
type GatewayProviderAuthStep = Schema.Schema.Type<
  typeof GatewayProviderAuthStepSchema
>

export const ProviderOAuthSessionResultSchema = Schema.Struct({
  step: GatewayProviderAuthStepSchema,
  credential: Schema.optional(GatewayProviderAuthCredentialSchema),
  scopes: Schema.optional(Schema.Array(Schema.String)),
  commitIdentity: Schema.optional(CommitIdentitySchema),
})

const signInFormPath = (loginId: string) =>
  `/gateway/v1/sign-in/${encodeURIComponent(loginId)}/form`

const signInReturnPath = (loginId: string) =>
  `/gateway/v1/sign-in/${encodeURIComponent(loginId)}/return`

export type SignInForm = {
  readonly action: string
  readonly fields: Readonly<Record<string, string>>
}
export type ProviderOAuthSessionResult = Schema.Schema.Type<
  typeof ProviderOAuthSessionResultSchema
>

type PendingInputRequest = {
  readonly kind: "prompt" | "manual_code" | "select"
  readonly allowEmpty: boolean
  readonly message: string
  readonly placeholder?: string
  readonly options?: ReadonlyArray<{
    readonly id: string
    readonly label: string
  }>
  readonly resolve: (value: string | undefined) => void
  readonly reject: (error: Error) => void
}

type ProviderOAuthSession = {
  readonly id: string
  readonly key: string
  readonly personId: string
  readonly providerId: string
  readonly abortController: AbortController
  readonly queue: GatewayProviderAuthStep[]
  readonly waiters: Array<(step: GatewayProviderAuthStep) => void>
  readonly cancelExpiry: () => void
  readonly expiresAt: string
  currentStep?: GatewayProviderAuthStep
  pendingInput?: PendingInputRequest
  credential?: GatewayProviderAuthCredential
  scopes?: ReadonlyArray<string>
  commitIdentity?: CommitIdentity
  form?: SignInForm
  returnWaiter?: {
    readonly resolve: (search: string) => void
    readonly reject: (error: Error) => void
  }
  abortReason?: string
}

type OuterProviderOAuthSessionManagerApi = {
  readonly start: (input: {
    readonly personId: string
    readonly providerId: string
    readonly provider: PluginModelAccessProviderDefinition
    readonly returnBaseUrl?: string
  }) => Effect.Effect<ProviderOAuthSessionResult, Error>
  readonly form: (loginId: string) => Effect.Effect<SignInForm | undefined>
  readonly returned: (input: {
    readonly loginId: string
    readonly search: string
  }) => Effect.Effect<boolean>
  readonly continue: (input: {
    readonly personId: string
    readonly providerId: string
    readonly loginId: string
    readonly value?: string
  }) => Effect.Effect<ProviderOAuthSessionResult, Error>
  readonly cancel: (input: {
    readonly personId: string
    readonly providerId: string
    readonly loginId: string
  }) => Effect.Effect<boolean>
  readonly clear: (
    personId: string,
    providerId: string,
    reason?: string,
  ) => Effect.Effect<void>
}

export class OuterProviderOAuthSessionManager extends EffectContext.Service<
  OuterProviderOAuthSessionManager,
  OuterProviderOAuthSessionManagerApi
>()("@outer/distro/OuterProviderOAuthSessionManager") {}

function sessionKey(personId: string, providerId: string): string {
  return `${personId}\u0000${providerId}`
}

function isTerminalStep(step: GatewayProviderAuthStep): boolean {
  return step.state === "success" || step.state === "error"
}

function supportsInlineManualCodeInput(input: {
  readonly usesCallbackServer: boolean | undefined
}): boolean {
  void input
  return false
}

function deviceCodeInstructions(input: {
  readonly userCode: string
  readonly expiresInSeconds?: number
}): string {
  const expiration =
    typeof input.expiresInSeconds === "number" &&
    Number.isFinite(input.expiresInSeconds) &&
    input.expiresInSeconds > 0
      ? ` The code expires in ${Math.ceil(input.expiresInSeconds / 60)} minutes.`
      : ""
  return `Enter code ${input.userCode} to finish sign-in.${expiration}`
}

function providerSupportsOAuth(
  provider: PluginModelAccessProviderDefinition,
): boolean {
  return (provider.methods ?? []).some(providerAuthMethodSignsIn)
}

class ProviderOAuthSessionManagerState {
  private readonly sessionsByKey = new Map<string, ProviderOAuthSession>()
  private readonly sessionsById = new Map<string, ProviderOAuthSession>()

  constructor(
    private readonly scheduleExpiry: (
      effect: Effect.Effect<void>,
    ) => () => void,
    private readonly stepChanged: (personId: string) => void,
  ) {}

  form(loginId: string): SignInForm | undefined {
    return this.sessionsById.get(loginId)?.form
  }

  returned(input: { readonly loginId: string; readonly search: string }) {
    const session = this.sessionsById.get(input.loginId)
    const waiter = session?.returnWaiter
    if (session === undefined || waiter === undefined) return false
    session.returnWaiter = undefined
    waiter.resolve(input.search)
    return true
  }

  async start(input: {
    readonly personId: string
    readonly providerId: string
    readonly provider: PluginModelAccessProviderDefinition
    readonly returnBaseUrl?: string
    readonly signal?: AbortSignal
  }): Promise<ProviderOAuthSessionResult> {
    const oauth = input.provider.oauth
    if (!oauth) {
      return {
        step: {
          state: "error",
          message: `OAuth is not available for provider "${input.providerId}".`,
        },
      }
    }

    if (!providerSupportsOAuth(input.provider)) {
      return {
        step: {
          state: "error",
          message: `Provider "${input.providerId}" does not support OAuth.`,
        },
      }
    }

    const key = sessionKey(input.personId, input.providerId)
    this.clear(input.personId, input.providerId, "A new login was started.")

    const supportsManualCodeInput = supportsInlineManualCodeInput({
      usesCallbackServer: oauth.usesCallbackServer,
    })
    const id = crypto.randomUUID()
    const abortController = new AbortController()
    const session: ProviderOAuthSession = {
      id,
      key,
      personId: input.personId,
      providerId: input.providerId,
      abortController,
      queue: [],
      waiters: [],
      expiresAt: new Date(Date.now() + OAUTH_SESSION_TTL_MS).toISOString(),
      cancelExpiry: this.scheduleExpiry(
        Effect.sleep(`${OAUTH_SESSION_TTL_MS} millis`).pipe(
          Effect.andThen(
            Effect.sync(() =>
              this.clear(
                input.personId,
                input.providerId,
                "Provider authorization session expired. Please try again.",
              ),
            ),
          ),
        ),
      ),
    }

    this.sessionsByKey.set(key, session)
    this.sessionsById.set(id, session)

    const returnBaseUrl = input.returnBaseUrl
    const browserReturn =
      returnBaseUrl === undefined
        ? {}
        : {
            returnUrl: new URL(signInReturnPath(id), returnBaseUrl).toString(),
            onReturn: () =>
              new Promise<string>((resolve, reject) => {
                session.returnWaiter?.reject(
                  new Error("A later page took the browser's return."),
                )
                session.returnWaiter = { resolve, reject }
              }),
          }

    void oauth
      .login({
        signal: abortController.signal,
        ...browserReturn,
        onAuth: (info) => {
          session.form =
            info.form === undefined || returnBaseUrl === undefined
              ? undefined
              : { action: info.url, fields: { ...info.form } }
          this.pushStep(session, {
            state: "authorize",
            loginId: session.id,
            url:
              session.form === undefined || returnBaseUrl === undefined
                ? info.url
                : new URL(signInFormPath(id), returnBaseUrl).toString(),
            ...(info.instructions ? { instructions: info.instructions } : {}),
            codeInput: supportsManualCodeInput,
            expiresAt: session.expiresAt,
          })
        },
        onDeviceCode: (info) => {
          this.pushStep(session, {
            state: "authorize",
            loginId: session.id,
            url: info.verificationUri,
            instructions: deviceCodeInstructions(info),
            deviceCode: info.userCode,
            codeInput: false,
            expiresAt: session.expiresAt,
          })
        },
        onPrompt: async (prompt) =>
          (await this.waitForInput(session, "prompt", {
            message: prompt.message,
            placeholder: prompt.placeholder,
            allowEmpty: prompt.allowEmpty === true,
          })) ?? "",
        onManualCodeInput: supportsManualCodeInput
          ? async () =>
              (await this.waitForInput(session, "manual_code", {
                message: "Paste the authorization code or redirect URL.",
                placeholder: "Paste code or redirect URL",
                allowEmpty: false,
              })) ?? ""
          : undefined,
        onSelect: async (prompt) =>
          await this.waitForInput(session, "select", {
            message: prompt.message,
            options: prompt.options,
            allowEmpty: true,
          }),
      })
      .then((credentials) => {
        if (!this.sessionsById.has(session.id)) {
          return
        }

        const credential = {
          type: "oauth",
          access: credentials.access,
          refresh: credentials.refresh,
          expires: credentials.expires,
        } satisfies GatewayProviderAuthCredential
        if (
          Schema.is(Schema.String)(credentials.accountId) &&
          credentials.accountId.trim()
        ) {
          Object.assign(credential, { accountId: credentials.accountId })
        }
        if (
          Schema.is(Schema.String)(credentials.enterpriseUrl) &&
          credentials.enterpriseUrl.trim()
        ) {
          Object.assign(credential, {
            enterpriseUrl: credentials.enterpriseUrl,
          })
        }
        if (Schema.is(Schema.Array(Schema.String))(credentials.scopes))
          session.scopes = credentials.scopes
        if (isCommitIdentity(credentials.commitIdentity))
          session.commitIdentity = credentials.commitIdentity
        session.credential = credential
        this.pushStep(session, { state: "success" })
      })
      .catch((error) => {
        if (!this.sessionsById.has(session.id)) {
          return
        }

        const errorText = Schema.decodeUnknownOption(Schema.String)(error)
        this.pushStep(session, {
          state: "error",
          message:
            session.abortReason ||
            (error instanceof Error && error.message.trim()
              ? error.message.trim()
              : errorText._tag === "Some" && errorText.value.trim()
                ? errorText.value.trim()
                : "Provider authorization failed."),
        })
      })

    return await this.waitForStep(session, undefined, input.signal)
  }

  async continue(input: {
    readonly personId: string
    readonly providerId: string
    readonly loginId: string
    readonly value?: string
    readonly signal?: AbortSignal
  }): Promise<ProviderOAuthSessionResult> {
    const session = this.sessionsById.get(input.loginId)
    const key = sessionKey(input.personId, input.providerId)
    if (!session || session.key !== key) {
      return {
        step: {
          state: "error",
          message: "Provider authorization session was not found. Start again.",
        },
      }
    }

    if (session.pendingInput && Object.hasOwn(input, "value")) {
      const pendingInput = session.pendingInput

      const rawValue = input.value ?? ""
      const value = pendingInput.allowEmpty ? rawValue : rawValue.trim()
      if (pendingInput.kind === "select") {
        const selected = value.trim()
        if (!selected) {
          session.pendingInput = undefined
          pendingInput.resolve(undefined)
          return await this.waitForStep(session, undefined, input.signal)
        }
        if (!pendingInput.options?.some((option) => option.id === selected)) {
          return {
            step: {
              state: "select",
              loginId: session.id,
              message: pendingInput.message,
              options: pendingInput.options ?? [],
            },
          }
        }
        session.pendingInput = undefined
        pendingInput.resolve(selected)
        return await this.waitForStep(session, undefined, input.signal)
      }

      if (!pendingInput.allowEmpty && !value) {
        const step = {
          state: pendingInput.kind,
          loginId: session.id,
          message: pendingInput.message,
        }
        if (pendingInput.placeholder)
          Object.assign(step, { placeholder: pendingInput.placeholder })
        if (pendingInput.allowEmpty) Object.assign(step, { allowEmpty: true })
        return {
          step,
        }
      }

      session.pendingInput = undefined
      pendingInput.resolve(value)
      return await this.waitForStep(session, undefined, input.signal)
    }

    return await this.waitForStep(
      session,
      OAUTH_SESSION_POLL_WAIT_MS,
      input.signal,
    )
  }

  cancel(input: {
    readonly personId: string
    readonly providerId: string
    readonly loginId: string
  }): boolean {
    const session = this.sessionsById.get(input.loginId)
    if (
      !session ||
      session.key !== sessionKey(input.personId, input.providerId)
    )
      return false
    this.disposeSession(session, "Sign-in was cancelled.")
    return true
  }

  clear(personId: string, providerId: string, reason?: string): void {
    const existing = this.sessionsByKey.get(sessionKey(personId, providerId))
    if (!existing) return
    this.disposeSession(existing, reason)
  }

  disposeAll(reason = "Gateway is shutting down."): void {
    for (const session of Array.from(this.sessionsById.values())) {
      this.disposeSession(session, reason)
    }
  }

  private disposeSession(
    session: ProviderOAuthSession,
    abortReason?: string,
  ): void {
    session.abortReason = abortReason
    session.cancelExpiry()
    this.sessionsByKey.delete(session.key)
    this.sessionsById.delete(session.id)
    this.stepChanged(session.personId)

    if (abortReason && session.waiters.length > 0) {
      const waiters = session.waiters.splice(0)
      const errorStep: GatewayProviderAuthStep = {
        state: "error",
        message: abortReason,
      }
      for (const resolve of waiters) {
        resolve(errorStep)
      }
    }

    session.pendingInput?.reject(
      new Error(abortReason || "Provider authorization was cancelled."),
    )
    session.pendingInput = undefined
    session.returnWaiter?.reject(
      new Error(abortReason || "Provider authorization was cancelled."),
    )
    session.returnWaiter = undefined
    session.form = undefined
    session.abortController.abort()
  }

  private pushStep(
    session: ProviderOAuthSession,
    step: GatewayProviderAuthStep,
  ): void {
    if (!this.sessionsById.has(session.id)) {
      return
    }

    session.currentStep = step
    this.stepChanged(session.personId)

    if (session.waiters.length > 0) {
      const waiters = session.waiters.splice(0)
      for (const resolve of waiters) {
        resolve(step)
      }
      return
    }

    session.queue.push(step)
  }

  private async waitForInput(
    session: ProviderOAuthSession,
    kind: "prompt" | "manual_code" | "select",
    input: {
      readonly message: string
      readonly placeholder?: string
      readonly allowEmpty: boolean
      readonly options?: ReadonlyArray<{
        readonly id: string
        readonly label: string
      }>
    },
  ): Promise<string | undefined> {
    if (kind === "select") {
      this.pushStep(session, {
        state: kind,
        loginId: session.id,
        message: input.message,
        options: [...(input.options ?? [])],
      })

      return await new Promise<string | undefined>((resolve, reject) => {
        session.pendingInput = {
          kind,
          allowEmpty: true,
          message: input.message,
          options: input.options ?? [],
          resolve,
          reject,
        }
      })
    }

    const step = {
      state: kind,
      loginId: session.id,
      message: input.message,
    }
    if (input.placeholder)
      Object.assign(step, { placeholder: input.placeholder })
    if (input.allowEmpty) Object.assign(step, { allowEmpty: true })
    this.pushStep(session, step)

    return await new Promise<string>((resolve, reject) => {
      const pendingInput: PendingInputRequest = {
        kind,
        allowEmpty: input.allowEmpty,
        message: input.message,
        resolve: (value) => resolve(value ?? ""),
        reject,
      }
      if (input.placeholder)
        Object.assign(pendingInput, { placeholder: input.placeholder })
      session.pendingInput = pendingInput
    })
  }

  private async waitForStep(
    session: ProviderOAuthSession,
    boundedWaitMs?: number,
    signal?: AbortSignal,
  ): Promise<ProviderOAuthSessionResult> {
    const current = session.currentStep
    const nextStep =
      session.queue.shift() ||
      (await new Promise<GatewayProviderAuthStep | undefined>((resolve) => {
        if (signal?.aborted) {
          resolve(undefined)
          return
        }
        let cancelBound = () => {}
        const release = () => {
          const index = session.waiters.indexOf(waiter)
          if (index < 0) return
          session.waiters.splice(index, 1)
          cancelBound()
          resolve(undefined)
        }
        const waiter = (step: GatewayProviderAuthStep) => {
          cancelBound()
          signal?.removeEventListener("abort", release)
          resolve(step)
        }
        session.waiters.push(waiter)
        signal?.addEventListener("abort", release, { once: true })
        if (boundedWaitMs === undefined || current === undefined) return
        cancelBound = this.scheduleExpiry(
          Effect.sleep(`${boundedWaitMs} millis`).pipe(
            Effect.andThen(
              Effect.sync(() => {
                signal?.removeEventListener("abort", release)
                cancelBound = () => {}
                release()
              }),
            ),
          ),
        )
      }))
    if (nextStep !== undefined && signal?.aborted) {
      session.queue.unshift(nextStep)
      return { step: current ?? nextStep }
    }
    if (nextStep === undefined && current !== undefined)
      return { step: current }
    if (nextStep === undefined)
      return {
        step: {
          state: "error",
          message: "Provider authorization session was not found. Start again.",
        },
      }
    const credential =
      nextStep.state === "success" ? session.credential : undefined
    const scopes = credential === undefined ? undefined : session.scopes

    session.currentStep = nextStep

    if (isTerminalStep(nextStep)) {
      this.disposeSession(session)
    }

    const result: Types.Mutable<ProviderOAuthSessionResult> = { step: nextStep }
    if (credential !== undefined) result.credential = credential
    if (scopes !== undefined) result.scopes = [...scopes]
    if (credential !== undefined && session.commitIdentity !== undefined)
      result.commitIdentity = session.commitIdentity
    return result
  }
}

export const outerProviderOAuthSessionManagerLayer = Layer.effect(
  OuterProviderOAuthSessionManager,
  Effect.acquireRelease(
    Effect.gen(function* () {
      const runFork = yield* FiberSet.makeRuntime<never, void, never>()
      const announceShown = yield* shownChangeAnnouncer
      const state = new ProviderOAuthSessionManagerState(
        (effect) => {
          const fiber = runFork(effect)
          return () => {
            runFork(Fiber.interrupt(fiber).pipe(Effect.asVoid))
          }
        },
        (personId) => {
          runFork(
            announceShown({
              scope: "person",
              id: personId,
              subject: RECORDS_CHANGED_SIGN_INS_SUBJECT,
            }),
          )
        },
      )
      return {
        state,
        service: OuterProviderOAuthSessionManager.of({
          start: (input) =>
            Effect.tryPromise({
              try: (signal) => state.start({ ...input, signal }),
              catch: (error) =>
                error instanceof Error ? error : new Error(String(error)),
            }),
          continue: (input) =>
            Effect.tryPromise({
              try: (signal) => state.continue({ ...input, signal }),
              catch: (error) =>
                error instanceof Error ? error : new Error(String(error)),
            }),
          cancel: (input) => Effect.sync(() => state.cancel(input)),
          form: (loginId) => Effect.sync(() => state.form(loginId)),
          returned: (input) => Effect.sync(() => state.returned(input)),
          clear: (personId, providerId, reason) =>
            Effect.sync(() => state.clear(personId, providerId, reason)),
        }),
      }
    }),
    ({ state }) => Effect.sync(() => state.disposeAll()),
  ).pipe(Effect.map(({ service }) => service)),
)
