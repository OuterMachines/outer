import type { OnboardingContinuation } from "#onboarding-continuation"
import {
  Action,
  Resource,
  type ResourceObserverPublisher,
  Surface,
} from "@outer/constellation"
import { useAction, useResource } from "@outer/constellation/react-dom"
import { AppLoadingScreen } from "@outer/ui-react"
import { OnboardingAccount } from "#onboarding-account"
import {
  AppSettingsGeneralUpdateAction,
  AppSettingsUpdatesRunAction,
} from "#internal/app-settings"
import { Duration, Effect, Schema, Scope } from "effect"
import { useState } from "react"
import {
  type OnboardingResult,
  OnboardingCommandSchema,
  OnboardingResultSchema,
  OuterClientOnboardingHost,
} from "#onboarding-host"

export const OnboardingAction = Action.define({
  id: "onboarding.command",
  input: OnboardingCommandSchema,
  success: OnboardingResultSchema,
  failure: Schema.Never,
  requires: [OuterClientOnboardingHost],
  concurrency: { policy: "drop-while-running" },
  diagnostics: {
    codec: Schema.Struct({ redacted: Schema.Literal(true) }),
    map: () => ({ redacted: true as const }),
  },
  failurePresentation: {
    codec: Schema.Never,
    map: (failure: never) => failure,
  },
  run: ({ input }) =>
    Effect.flatMap(OuterClientOnboardingHost, (host) => host.command(input)),
})
const ONBOARDING_STATUS_FIRST_POLL = Duration.millis(1)
const ONBOARDING_STATUS_POLL = Duration.millis(500)

const onboardingStatusPolls = (result: OnboardingResult) =>
  result.kind === "starting"

const OnboardingStatusInputSchema = Schema.Struct({
  attempt: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  seed: OnboardingResultSchema,
})

const OnboardingStatusSchema = Schema.Struct({
  attempt: OnboardingStatusInputSchema.fields.attempt,
  result: OnboardingResultSchema,
})

const OnboardingStatusResource = Resource.define({
  id: "outer.onboarding.status",
  input: OnboardingStatusInputSchema,
  value: OnboardingStatusSchema,
  failure: Schema.Never,
  requires: [OuterClientOnboardingHost] as const,
  key: {
    codec: Schema.String,
    select: ({ attempt }) => `onboarding-status:${attempt}`,
  },
  mode: "observer",
  refreshOn: "none",
  acquire: (input: {
    readonly input: typeof OnboardingStatusInputSchema.Type
    readonly key: string
    readonly publish: ResourceObserverPublisher<
      typeof OnboardingStatusSchema.Encoded
    >
  }): Effect.Effect<void, never, OuterClientOnboardingHost | Scope.Scope> =>
    Effect.gen(function* () {
      const host = yield* OuterClientOnboardingHost
      const attempt = input.input.attempt
      let current = input.input.seed
      yield* input.publish.initial({ attempt, result: current })
      yield* input.publish.drain
      let delay =
        attempt === 0 ? ONBOARDING_STATUS_FIRST_POLL : ONBOARDING_STATUS_POLL
      while (onboardingStatusPolls(current)) {
        yield* Effect.sleep(delay)
        current = yield* host.command({ kind: "status" })
        yield* input.publish.live({ attempt, result: current })
        delay = ONBOARDING_STATUS_POLL
      }
      return yield* Effect.never
    }),
})

export const OuterOnboardingSurface = Surface.define({
  id: "outer.onboarding",
  version: 1,
  input: Schema.Struct({ initial: OnboardingResultSchema }),
  requiredCapabilities: [],
  actions: [
    { id: OnboardingAction.id },
    { id: AppSettingsGeneralUpdateAction.id },
    { id: AppSettingsUpdatesRunAction.id },
  ],
  semantics: { codec: Schema.Struct({ step: Schema.String }) },
  fixtures: [],
})

export function OuterOnboarding(props: {
  readonly continuation?: OnboardingContinuation
  readonly input: typeof OuterOnboardingSurface.input.Type
}) {
  const action = useAction(OnboardingAction)
  const [status, setStatus] = useState({
    attempt: 0,
    seed: props.input.initial,
  })
  const [seen, setSeen] = useState<unknown>()
  const [accountSubmitted, setAccountSubmitted] = useState(false)
  const [setupRequired, setSetupRequired] = useState(false)
  const [setupCodeRequired, setSetupCodeRequired] = useState(false)
  const [signupAllowed, setSignupAllowed] = useState(false)
  const [inviteRequired, setInviteRequired] = useState(false)
  const [inviteCode, setInviteCode] = useState<string>()
  const [address, setAddress] = useState<string>()
  const [otherOuterOffered, setOtherOuterOffered] = useState(false)
  const [suggestedAddress, setSuggestedAddress] = useState<string>()
  const latest = action.state.latest
  if (latest._tag === "succeeded" && latest.value !== seen) {
    setSeen(latest.value)
    setStatus((current) => ({
      attempt: current.attempt + 1,
      seed: latest.value,
    }))
  }
  const observed = useResource(OnboardingStatusResource, status)
  const result =
    (observed.status === "ready" || observed.status === "refreshing") &&
    observed.value.attempt === status.attempt
      ? observed.value.result
      : status.seed
  if (result.kind === "welcome" && setupRequired !== result.setupRequired)
    setSetupRequired(result.setupRequired)
  if (
    result.kind === "welcome" &&
    setupCodeRequired !== (result.setupCodeRequired ?? false)
  )
    setSetupCodeRequired(result.setupCodeRequired ?? false)
  if (
    result.kind === "welcome" &&
    signupAllowed !== (result.signupAllowed ?? false)
  )
    setSignupAllowed(result.signupAllowed ?? false)
  if (
    result.kind === "welcome" &&
    inviteRequired !== (result.inviteRequired ?? false)
  )
    setInviteRequired(result.inviteRequired ?? false)
  if (result.kind === "welcome" && inviteCode !== result.inviteCode)
    setInviteCode(result.inviteCode)
  if (result.kind === "welcome" && address !== result.address)
    setAddress(result.address)
  if (
    result.kind === "welcome" &&
    otherOuterOffered !== (result.otherOuterOffered ?? false)
  )
    setOtherOuterOffered(result.otherOuterOffered ?? false)
  if (result.kind === "welcome" && suggestedAddress !== result.suggestedAddress)
    setSuggestedAddress(result.suggestedAddress)
  const openingWorkspace = result.kind === "starting" || result.kind === "ready"
  if (openingWorkspace && !accountSubmitted)
    return (
      <AppLoadingScreen
        label={
          result.kind === "starting" ? result.message : "Opening your workspace"
        }
      />
    )
  return (
    <OnboardingAccount
      continuation={props.continuation}
      setupRequired={setupRequired}
      setupCodeRequired={setupCodeRequired}
      signupAllowed={signupAllowed}
      inviteRequired={inviteRequired}
      inviteCode={inviteCode}
      address={address}
      otherOuterOffered={otherOuterOffered}
      suggestedAddress={suggestedAddress}
      pending={action.state.active.length > 0 || openingWorkspace}
      error={result.kind === "failed" ? result.message : undefined}
      onSubmit={(command) => {
        setAccountSubmitted(true)
        action.execute(command)
      }}
      onRetry={() => action.execute({ kind: "status" })}
    />
  )
}
