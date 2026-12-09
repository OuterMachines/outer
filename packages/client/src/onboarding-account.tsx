import {
  OnboardingContinuationSlot,
  useOnboardingContinuation,
  type OnboardingContinuation,
} from "#onboarding-continuation"
import { useState } from "react"
import {
  Markdown,
  Button,
  Message,
  MessageConfirmation,
  MessageForm,
  MessageFormField,
  OptionListActions,
  Text,
} from "@outer/ui-react"
import type {
  OnboardingAccountHistory,
  OnboardingCommand,
} from "#onboarding-host"
import {
  validateOnboardingAccountFields,
  validateOnboardingJoinFields,
  type OnboardingAccountValidationError,
} from "#internal/onboarding-account-validation"
import { OnboardingLayout } from "#onboarding-layout"

type OnboardingAccountProps =
  | {
      readonly setupRequired: boolean
      readonly setupCodeRequired?: boolean
      readonly signupAllowed?: boolean
      readonly inviteRequired?: boolean
      readonly inviteCode?: string
      readonly address?: string
      readonly otherOuterOffered?: boolean
      readonly suggestedAddress?: string
      readonly pending: boolean
      readonly error?: string
      readonly onSubmit: (command: OnboardingCommand) => void
      readonly onRetry: () => void
    }
  | { readonly history: OnboardingAccountHistory }

export function OnboardingAccount(
  props: OnboardingAccountProps & {
    readonly continuation?: OnboardingContinuation
  },
) {
  const continuationLayout = useOnboardingContinuation(props.continuation)
  const confirmed = continuationLayout !== undefined
  const history = "history" in props ? props.history : undefined
  const setupRequired =
    "setupRequired" in props ? props.setupRequired : props.history.setupRequired
  const pending = !confirmed && "pending" in props && props.pending
  const reportedError = "error" in props ? props.error : undefined
  const address = "address" in props ? props.address : undefined
  const setupCodeRequired =
    "setupCodeRequired" in props && props.setupCodeRequired === true
  const signupAllowed =
    !setupRequired && "signupAllowed" in props && props.signupAllowed === true
  const inviteRequired =
    signupAllowed && "inviteRequired" in props && props.inviteRequired === true
  const linkedInvite =
    signupAllowed && "inviteCode" in props ? props.inviteCode : undefined
  const closedInvite =
    !setupRequired &&
    !signupAllowed &&
    "inviteCode" in props &&
    props.inviteCode !== undefined
  const otherOuterOffered =
    !setupRequired &&
    address !== undefined &&
    "otherOuterOffered" in props &&
    props.otherOuterOffered === true
  const suggestedAddress =
    "suggestedAddress" in props ? props.suggestedAddress : undefined
  const disabled = pending || confirmed || history !== undefined
  const [choice, setChoice] = useState<
    "create" | "connect" | "join" | "other" | undefined
  >(history?.kind)
  const [fields, setFields] = useState({
    url:
      history?.kind === "connect"
        ? history.url
        : history?.kind === "join"
          ? history.address
          : "",
    username: history?.kind === "join" ? "" : (history?.userId ?? ""),
    password: "",
    confirmPassword: "",
    setupCode: "",
    inviteCode: "",
    code: "",
  })
  const [validation, setValidation] =
    useState<OnboardingAccountValidationError>()
  const [dismissedError, setDismissedError] = useState<string>()
  const error = reportedError === dismissedError ? undefined : reportedError
  const [appliedInvite, setAppliedInvite] = useState<string>()
  if (
    linkedInvite !== undefined &&
    appliedInvite !== linkedInvite &&
    history === undefined
  ) {
    setAppliedInvite(linkedInvite)
    setChoice("create")
    setFields({ ...fields, inviteCode: linkedInvite })
  }
  const creating = choice === "create"
  const joiningComputer = choice === "join"
  const connectingOther = choice === "other"
  const signingIn =
    !creating && !joiningComputer && !connectingOther && !setupRequired
  const joinOffered = address === undefined && setupRequired
  const messages = (
    <>
      <Message
        messageId="onboarding-welcome"
        sender="Otto"
        timestamp="Just now"
      >
        <Markdown source="Welcome to Outer! I’ll help you get set up, one step at a time." />
      </Message>
      <Message
        messageId="onboarding-account-choice"
        sender="Otto"
        timestamp="Just now"
        spacing={8}
      >
        <MessageForm label="Account setup">
          <Markdown
            source={
              setupRequired
                ? "New to Outer? Create an account. Already using Outer on another computer? Sign in to it from here, or add this computer to it so your work can run here too."
                : closedInvite
                  ? "This Outer isn’t taking new accounts right now. Sign in if you already have one."
                  : linkedInvite !== undefined
                    ? "You’ve been invited to this Outer. Create your account, or sign in if you already have one."
                    : signupAllowed && inviteRequired
                      ? "Sign in, or create an account with an invite from this Outer’s admin."
                      : signupAllowed
                        ? "Sign in, or create a new account on this Outer."
                        : otherOuterOffered
                          ? "Sign in to your account on this computer, or to Outer on another computer."
                          : "Sign in to your account."
            }
          />
          <OptionListActions
            label="Account setup"
            selectedValue={choice}
            disabled={disabled || choice !== undefined}
            onSelect={(value) => {
              if (
                value === "create" ||
                value === "connect" ||
                value === "join" ||
                value === "other"
              ) {
                setDismissedError(reportedError)
                setChoice(value)
                if (
                  value !== "create" &&
                  (value !== "connect" || setupRequired) &&
                  fields.url === "" &&
                  suggestedAddress !== undefined
                )
                  setFields({ ...fields, url: suggestedAddress })
              }
            }}
            options={[
              ...(setupRequired
                ? [{ value: "create", label: "Create an account" }]
                : []),
              {
                value: "connect",
                label: setupRequired
                  ? "Sign in to Outer on another computer"
                  : "Sign in",
              },
              ...(otherOuterOffered
                ? [
                    {
                      value: "other",
                      label: "Sign in to Outer on another computer",
                    },
                  ]
                : []),
              ...(joinOffered
                ? [{ value: "join", label: "Add this computer to my Outer" }]
                : []),
              ...(signupAllowed
                ? [{ value: "create", label: "Create an account" }]
                : []),
            ]}
          />
        </MessageForm>
      </Message>
      {choice ? (
        <Message
          messageId="onboarding-account-form"
          sender="Otto"
          timestamp="Just now"
          spacing={8}
        >
          <MessageForm
            label={
              creating
                ? "Create your account"
                : joiningComputer
                  ? "Add this computer"
                  : signingIn
                    ? "Sign in to your account"
                    : "Sign in to Outer on another computer"
            }
            noValidate
            onInput={() => setValidation(undefined)}
            onKeyDown={(event) => {
              if (event.key === "Escape") setValidation(undefined)
            }}
            onSubmit={(event) => {
              if (disabled || !("onSubmit" in props)) return
              setDismissedError(undefined)
              if (joiningComputer) {
                const next = validateOnboardingJoinFields(fields)
                setValidation(next)
                if (next) {
                  const field = event.currentTarget.elements.namedItem(
                    next.field,
                  )
                  if (field instanceof HTMLInputElement) field.focus()
                  return
                }
                props.onSubmit({
                  kind: "join",
                  address: fields.url.trim(),
                  code: fields.code.trim(),
                })
                return
              }
              const submitted =
                address === undefined || connectingOther
                  ? fields
                  : { ...fields, url: address }
              const next = validateOnboardingAccountFields(
                creating,
                submitted,
                setupCodeRequired,
                inviteRequired,
              )
              setValidation(next)
              if (next) {
                const field = event.currentTarget.elements.namedItem(next.field)
                if (field instanceof HTMLInputElement) field.focus()
                return
              }
              const command = !creating
                ? {
                    kind: "connect" as const,
                    url: submitted.url.trim(),
                    userId: fields.username.trim(),
                    password: fields.password,
                  }
                : !setupRequired
                  ? {
                      kind: "signup" as const,
                      userId: fields.username.trim(),
                      password: fields.password,
                      ...(inviteRequired
                        ? { inviteCode: fields.inviteCode.trim() }
                        : {}),
                    }
                  : {
                      kind: "create" as const,
                      userId: fields.username.trim(),
                      password: fields.password,
                      ...(setupCodeRequired
                        ? { setupCode: fields.setupCode.trim() }
                        : {}),
                    }
              props.onSubmit(command)
            }}
          >
            <Markdown
              source={
                creating
                  ? "Let’s create your account."
                  : joiningComputer
                    ? "This computer joins your Outer as one more computer that can run your work. On a computer that’s already in your Outer, open Computers, choose Connect a device and then Computer. Paste the link it shows, or enter its address and code."
                    : signingIn
                      ? "Let’s sign in to your account."
                      : "On the computer your Outer runs on, open Computers and choose Connect a device. Paste its App link here, or enter that computer’s address, then sign in there."
              }
            />
            {address !== undefined &&
            !connectingOther &&
            (!creating || !setupRequired) ? (
              <MessageFormField
                label="Outer address"
                name="url"
                disabled
                value={`Connected to ${URL.canParse(address) ? new URL(address).host : address}`}
                readOnly
              />
            ) : joiningComputer ? (
              <>
                <MessageFormField
                  label="Address or link"
                  name="url"
                  error={
                    validation?.field === "url" ? validation.message : undefined
                  }
                  placeholder="Paste the link, or enter the address"
                  autoComplete="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  required
                  disabled={disabled}
                  value={fields.url}
                  onChange={(event) =>
                    setFields({ ...fields, url: event.currentTarget.value })
                  }
                />
                <MessageFormField
                  label="Code"
                  name="code"
                  error={
                    validation?.field === "code"
                      ? validation.message
                      : undefined
                  }
                  placeholder="ABCD-2345"
                  autoComplete="one-time-code"
                  autoCapitalize="characters"
                  spellCheck={false}
                  maxLength={16}
                  disabled={disabled}
                  value={fields.code}
                  onChange={(event) =>
                    setFields({ ...fields, code: event.currentTarget.value })
                  }
                />
              </>
            ) : !creating ? (
              <MessageFormField
                label="Address or App link"
                name="url"
                error={
                  validation?.field === "url" ? validation.message : undefined
                }
                type="url"
                placeholder="Paste the App link, or enter the address"
                autoComplete="url"
                autoCapitalize="none"
                spellCheck={false}
                required
                disabled={disabled}
                value={fields.url}
                onChange={(event) =>
                  setFields({ ...fields, url: event.currentTarget.value })
                }
              />
            ) : null}
            {joiningComputer ? null : (
              <>
                <MessageFormField
                  label="Username"
                  name="username"
                  error={
                    validation?.field === "username"
                      ? validation.message
                      : undefined
                  }
                  placeholder={
                    creating ? "Choose a username" : "Enter your username"
                  }
                  autoComplete="username"
                  autoCapitalize="none"
                  spellCheck={false}
                  required
                  maxLength={2048}
                  disabled={disabled}
                  value={fields.username}
                  onChange={(event) =>
                    setFields({
                      ...fields,
                      username: event.currentTarget.value,
                    })
                  }
                />
                <MessageFormField
                  label="Password"
                  name="password"
                  error={
                    validation?.field === "password"
                      ? validation.message
                      : undefined
                  }
                  type="password"
                  placeholder={
                    history
                      ? "••••••••"
                      : creating
                        ? "Create a password"
                        : "Enter your password"
                  }
                  autoComplete={creating ? "new-password" : "current-password"}
                  required
                  maxLength={2048}
                  disabled={disabled}
                  value={fields.password}
                  onChange={(event) =>
                    setFields({
                      ...fields,
                      password: event.currentTarget.value,
                    })
                  }
                />
              </>
            )}
            {creating ? (
              <MessageFormField
                label="Confirm password"
                name="confirmPassword"
                error={
                  validation?.field === "confirmPassword"
                    ? validation.message
                    : undefined
                }
                type="password"
                placeholder={history ? "••••••••" : "Re-enter your password"}
                autoComplete="new-password"
                required
                maxLength={2048}
                disabled={disabled}
                value={fields.confirmPassword}
                onChange={(event) =>
                  setFields({
                    ...fields,
                    confirmPassword: event.currentTarget.value,
                  })
                }
              />
            ) : null}
            {creating && setupCodeRequired ? (
              <MessageFormField
                label="Setup code"
                name="setupCode"
                error={
                  validation?.field === "setupCode"
                    ? validation.message
                    : undefined
                }
                placeholder="Shown where Outer started"
                autoComplete="one-time-code"
                autoCapitalize="characters"
                spellCheck={false}
                required
                maxLength={64}
                disabled={disabled}
                value={fields.setupCode}
                onChange={(event) =>
                  setFields({ ...fields, setupCode: event.currentTarget.value })
                }
              />
            ) : null}
            {creating && inviteRequired ? (
              <MessageFormField
                label="Invite code"
                name="inviteCode"
                error={
                  validation?.field === "inviteCode"
                    ? validation.message
                    : undefined
                }
                placeholder="ABCD-2345"
                autoComplete="one-time-code"
                autoCapitalize="characters"
                spellCheck={false}
                required
                maxLength={16}
                disabled={disabled}
                value={fields.inviteCode}
                onChange={(event) =>
                  setFields({
                    ...fields,
                    inviteCode: event.currentTarget.value,
                  })
                }
              />
            ) : null}
            {error ? (
              <div role="alert">
                <Text tone="critical">{error}</Text>
              </div>
            ) : null}
            <MessageConfirmation
              submit
              disabled={disabled}
              loading={pending}
              loadingLabel={
                creating
                  ? undefined
                  : joiningComputer
                    ? "Joining"
                    : "Signing in"
              }
              confirmLabel={history || confirmed ? "Confirmed" : "Confirm"}
              onBack={
                history || confirmed
                  ? undefined
                  : () => {
                      setChoice(undefined)
                      setValidation(undefined)
                      setDismissedError(reportedError)
                      setFields({
                        url: "",
                        username: "",
                        password: "",
                        confirmPassword: "",
                        setupCode: "",
                        inviteCode: linkedInvite ?? "",
                        code: "",
                      })
                    }
              }
            />
          </MessageForm>
        </Message>
      ) : null}
      {!choice && error ? (
        <Message
          messageId="onboarding-error"
          sender="Otto"
          timestamp="Just now"
          spacing={8}
        >
          <Text tone="critical">{error}</Text>
          <Button
            disabled={pending}
            onPress={"onRetry" in props ? props.onRetry : undefined}
          >
            Try again
          </Button>
        </Message>
      ) : null}
    </>
  )
  return history ? (
    messages
  ) : (
    <OnboardingLayout step={choice ? 1 : 0} {...continuationLayout}>
      {messages}
      {props.continuation ? (
        <OnboardingContinuationSlot continuation={props.continuation} />
      ) : null}
    </OnboardingLayout>
  )
}
