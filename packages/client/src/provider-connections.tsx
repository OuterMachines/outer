import { useAction, useResource } from "@outer/constellation/react-dom"
import {
  articled,
  Button,
  ChoiceInput,
  DeviceCodePanel,
  InstructionText,
  ProviderConnectionActions,
  ProviderConnectionField,
  ProviderConnectionModal,
  Stack,
  Text,
} from "@outer/ui-react"
import {
  type GatewayProviderAuthStep,
  normalizeProviderAuthToken,
  ProviderAuthTokenSchema,
} from "@outer/gate/contracts/users-auth"
import { Schema } from "effect"
import { useState } from "react"
import { OuterPluginsResource } from "#internal/plugins"
import {
  ProviderConnectionAction,
  ProviderConnectionsResource,
  ProviderSignInAction,
  type ProviderSignInWatchInput,
  ProviderSignInWatchResource,
  type ProviderConnectionCommand,
  type ProviderConnectionsSnapshot,
  type ProviderConnectionsUnavailableSchema,
} from "#provider-connections-data"

type Provider = ProviderConnectionsSnapshot["providers"][number]

export type ProviderSignInView = {
  readonly result: ProviderConnectionsSnapshot | undefined
  readonly pending: boolean
  readonly error: string | undefined
}

const IDLE_PROVIDER_SIGN_IN_WATCH: ProviderSignInWatchInput = {
  providerId: null,
  loginId: null,
  expiresAt: null,
}

const PROVIDER_SIGN_IN_WATCH_FAILED =
  "Sign-in could not continue. Please try again."

export function useProviderConnections(refreshKey?: string) {
  const plugins = useResource(OuterPluginsResource, { version: 1 })
  const installed =
    plugins.status === "ready" || plugins.status === "refreshing"
      ? plugins.value.installed.join(",")
      : undefined
  const resource = useResource(ProviderConnectionsResource, {
    refreshKey: refreshKey ?? installed,
  })
  const action = useAction(ProviderConnectionAction)
  const signInAction = useAction(ProviderSignInAction)
  const latest = action.state.latest
  const signInLatest = signInAction.state.latest
  const started =
    signInLatest._tag === "succeeded" ? signInLatest.value : undefined
  const watchInput: ProviderSignInWatchInput =
    started?.authorization?.step.state === "authorize"
      ? {
          providerId: started.authorization.providerId,
          loginId: started.authorization.step.loginId,
          expiresAt: started.authorization.step.expiresAt ?? null,
        }
      : IDLE_PROVIDER_SIGN_IN_WATCH
  const watch = useResource(ProviderSignInWatchResource, watchInput)
  const watched =
    watchInput.loginId !== null &&
    (watch.status === "ready" || watch.status === "refreshing")
      ? (watch.value ?? undefined)
      : undefined
  const [saved, setSaved] = useState<{
    readonly snapshot?: ProviderConnectionsSnapshot
    readonly readFailed: boolean
  }>({ readFailed: false })
  const [seen, setSeen] = useState<{
    readonly resource?: ProviderConnectionsSnapshot
    readonly failure?: typeof ProviderConnectionsUnavailableSchema.Type
    readonly command?: ProviderConnectionsSnapshot
    readonly signIn?: ProviderConnectionsSnapshot
    readonly watched?: ProviderConnectionsSnapshot
  }>({})
  if (
    (resource.status === "ready" || resource.status === "refreshing") &&
    resource.value !== seen.resource
  ) {
    setSeen((previous) => ({ ...previous, resource: resource.value }))
    setSaved({ snapshot: resource.value, readFailed: false })
  }
  if (resource.status === "failed" && resource.failure !== seen.failure) {
    setSeen((previous) => ({ ...previous, failure: resource.failure }))
    setSaved((previous) => ({ ...previous, readFailed: true }))
  }
  if (latest._tag === "succeeded" && latest.value !== seen.command) {
    setSeen((previous) => ({ ...previous, command: latest.value }))
    setSaved({ snapshot: latest.value, readFailed: false })
  }
  if (started && started !== seen.signIn) {
    setSeen((previous) => ({ ...previous, signIn: started }))
    setSaved({ snapshot: started, readFailed: false })
  }
  if (watched && watched !== seen.watched) {
    setSeen((previous) => ({ ...previous, watched }))
    setSaved({ snapshot: watched, readFailed: false })
  }
  const snapshot =
    saved.snapshot ??
    (resource.status === "ready" || resource.status === "refreshing"
      ? resource.value
      : undefined)
  return {
    snapshot,
    pending: action.state.active.length > 0 || action.state.queued.length > 0,
    failed: latest._tag === "expected-failure" || saved.readFailed,
    signIn: {
      result: watched ?? started,
      pending:
        signInAction.state.active.length > 0 ||
        signInAction.state.queued.length > 0,
      error:
        signInLatest._tag === "expected-failure"
          ? signInLatest.presentation.label
          : watchInput.loginId !== null && watch.status === "failed"
            ? PROVIDER_SIGN_IN_WATCH_FAILED
            : undefined,
    },
    onCommand: action.execute,
    onSignIn: signInAction.execute,
  }
}

export function ProviderConnectionFields({
  provider,
  snapshot,
  pending,
  failed,
  signIn,
  adding = false,
  onCommand,
  onSignIn,
  onClosed,
}: {
  readonly provider: Provider
  readonly snapshot: ProviderConnectionsSnapshot
  readonly pending: boolean
  readonly failed: boolean
  readonly signIn: ProviderSignInView
  readonly adding?: boolean
  readonly onClosed?: () => void
  readonly onCommand: (command: ProviderConnectionCommand) => void
  readonly onSignIn: (command: ProviderConnectionCommand) => void
}) {
  const [open, setOpen] = useState(true)
  const [secret, setSecret] = useState("")
  const [reply, setReply] = useState("")
  const [confirmDisconnect, setConfirmDisconnect] = useState(false)
  const [submission, setSubmission] = useState<{
    readonly snapshot: ProviderConnectionsSnapshot
    readonly closeOnSuccess: boolean
  }>()
  const [authorizationStarted, setAuthorizationStarted] = useState(false)
  const authorization =
    authorizationStarted && snapshot.authorization?.providerId === provider.id
      ? snapshot.authorization.step
      : undefined
  const hasApiKey = provider.methods.some((method) => method.type === "api_key")
  const tokenMethod = provider.methods.find((method) => method.type === "token")
  const [tokenSecret, setTokenSecret] = useState("")
  const [tokenInvalid, setTokenInvalid] = useState(false)
  const deviceCodeMethod = provider.methods.find(
    (method) => method.type === "device_code",
  )
  const [signInBaseline, setSignInBaseline] = useState(signIn.result)
  const deviceStep =
    deviceCodeMethod &&
    signIn.result !== signInBaseline &&
    signIn.result?.authorization?.providerId === provider.id
      ? signIn.result.authorization.step
      : null
  const onClose = () => {
    if (deviceStep?.state === "authorize")
      onSignIn({
        kind: "cancel_authorization",
        providerId: provider.id,
        loginId: deviceStep.loginId,
      })
    setSecret("")
    setTokenSecret("")
    setReply("")
    setOpen(false)
    onClosed?.()
  }
  if (submission && !pending && !failed && snapshot !== submission.snapshot) {
    setSubmission(undefined)
    if (submission.closeOnSuccess || authorization?.state === "success")
      onClose()
  }
  const submit = (
    command: ProviderConnectionCommand,
    closeOnSuccess = false,
  ) => {
    setSubmission({ snapshot, closeOnSuccess })
    onCommand(command)
  }
  const submitReply = (value?: string) => {
    if (!authorization || !("loginId" in authorization)) return
    submit({
      kind: "authorization_reply",
      providerId: provider.id,
      loginId: authorization.loginId,
      ...(value === undefined ? {} : { value }),
    })
    setReply("")
  }
  const oauthInProgress =
    authorization &&
    authorization.state !== "error" &&
    authorization.state !== "success"
  return (
    <ProviderConnectionModal
      open={open}
      title={
        adding && provider.connected
          ? `Add ${articled(provider.name)} account`
          : `${provider.connected ? "Manage" : "Connect"} ${provider.name}`
      }
      description={
        provider.sourcePlugin
          ? `Provided by ${provider.sourcePlugin.name} plugin`
          : "Available across all your Spaces."
      }
      pending={pending}
      onClose={onClose}
    >
      {failed ? (
        <div role="alert">
          <Text tone="critical">
            The connection could not be updated. Please try again.
          </Text>
        </div>
      ) : null}
      {provider.remediation ? (
        <Text tone="critical">
          Rotate this credential with the provider, then reconnect it here.
        </Text>
      ) : null}
      {confirmDisconnect ? (
        <>
          <Text>
            This disconnects {provider.name} for your account across all Spaces.
          </Text>
          <ProviderConnectionActions>
            <Button
              size="card"
              disabled={pending}
              onPress={() => setConfirmDisconnect(false)}
            >
              Cancel
            </Button>
            <Button
              size="card"
              tone="critical"
              disabled={pending}
              loading={pending}
              loadingLabel="Disconnecting"
              onPress={() =>
                submit({ kind: "disconnect", providerId: provider.id }, true)
              }
            >
              Confirm disconnect
            </Button>
          </ProviderConnectionActions>
        </>
      ) : (
        <>
          {deviceCodeMethod && !oauthInProgress ? (
            <DeviceCodeSignIn
              providerName={provider.name}
              instructions={deviceCodeMethod.instructions}
              step={deviceStep}
              pending={signIn.pending}
              error={signIn.error}
              onStart={() => {
                setSignInBaseline(signIn.result)
                onSignIn({ kind: "authorize", providerId: provider.id })
              }}
            />
          ) : null}
          {tokenMethod && !oauthInProgress ? (
            <form
              onSubmit={(event) => {
                event.preventDefault()
                const token = normalizeProviderAuthToken(tokenSecret)
                if (pending || !token) return
                setTokenSecret("")
                if (!Schema.is(ProviderAuthTokenSchema)(token)) {
                  setTokenInvalid(true)
                  return
                }
                setTokenInvalid(false)
                submit(
                  {
                    kind: "connect_token",
                    providerId: provider.id,
                    token,
                  },
                  true,
                )
              }}
            >
              <Stack gap="relaxed">
                <Stack gap="normal">
                  {tokenMethod.instructions ? (
                    <InstructionText
                      tone="muted"
                      text={tokenMethod.instructions}
                    />
                  ) : null}
                  <ProviderConnectionField
                    label={
                      provider.connected && !adding
                        ? `Replacement ${tokenMethod.label.toLocaleLowerCase()}`
                        : tokenMethod.label
                    }
                    secret
                    placeholder="Paste your setup token"
                    autoComplete="off"
                    spellCheck={false}
                    value={tokenSecret}
                    disabled={pending}
                    onChange={(event) => {
                      setTokenSecret(event.currentTarget.value)
                      setTokenInvalid(false)
                    }}
                  />
                  {tokenInvalid ? (
                    <div role="alert">
                      <Text tone="critical">
                        That token was not accepted. Copy the whole token and
                        try again.
                      </Text>
                    </div>
                  ) : null}
                </Stack>
                <ProviderConnectionActions>
                  <Button size="card" disabled={pending} onPress={onClose}>
                    Cancel
                  </Button>
                  <Button
                    size="card"
                    type="submit"
                    variant="solid"
                    disabled={pending || !tokenSecret.trim()}
                    loading={pending && submission?.closeOnSuccess === true}
                    loadingLabel="Connecting"
                  >
                    {provider.connected && !adding
                      ? "Replace token"
                      : "Connect"}
                  </Button>
                </ProviderConnectionActions>
              </Stack>
            </form>
          ) : null}
          {hasApiKey && !oauthInProgress ? (
            <form
              onSubmit={(event) => {
                event.preventDefault()
                if (pending || !secret.trim()) return
                submit(
                  {
                    kind: "connect_api_key",
                    providerId: provider.id,
                    apiKey: secret.trim(),
                  },
                  true,
                )
                setSecret("")
              }}
            >
              <Stack gap="relaxed">
                <ProviderConnectionField
                  label={
                    provider.connected && !adding
                      ? "Replacement API key"
                      : "API key"
                  }
                  description="Any agent can use it once it's connected."
                  secret
                  placeholder="Paste your API key"
                  autoComplete="off"
                  spellCheck={false}
                  value={secret}
                  disabled={pending}
                  onChange={(event) => setSecret(event.currentTarget.value)}
                />
                <ProviderConnectionActions>
                  <Button size="card" disabled={pending} onPress={onClose}>
                    Cancel
                  </Button>
                  <Button
                    size="card"
                    type="submit"
                    variant="solid"
                    disabled={pending || !secret.trim()}
                    loading={pending && submission?.closeOnSuccess === true}
                    loadingLabel="Connecting"
                  >
                    {provider.connected && !adding
                      ? "Replace API key"
                      : "Connect"}
                  </Button>
                </ProviderConnectionActions>
              </Stack>
            </form>
          ) : null}
          {!oauthInProgress
            ? provider.methods
                .filter((method) => method.type === "oauth")
                .map((method) => (
                  <Button
                    key={method.type}
                    size="settings"
                    variant={hasApiKey || tokenMethod ? "muted" : "native"}
                    disabled={pending}
                    loading={pending && authorizationStarted}
                    loadingLabel="Connecting"
                    onPress={() => {
                      setAuthorizationStarted(true)
                      setReply("")
                      submit({ kind: "authorize", providerId: provider.id })
                    }}
                  >
                    {method.label || "Sign in"}
                  </Button>
                ))
            : null}
          {authorization ? (
            <Stack gap="relaxed">
              {authorization?.state === "authorize" ? (
                <>
                  <a
                    href={
                      /^https?:\/\//u.test(authorization.url)
                        ? authorization.url
                        : undefined
                    }
                    target="_blank"
                    rel="noreferrer"
                  >
                    Open sign-in page
                  </a>
                  {authorization.instructions ? (
                    <Text>{authorization.instructions}</Text>
                  ) : null}
                  {authorization.deviceCode ? (
                    <Text>Device code: {authorization.deviceCode}</Text>
                  ) : null}
                  {authorization.codeInput ? (
                    <ProviderConnectionField
                      label="Authorization code"
                      placeholder="Paste your authorization code"
                      value={reply}
                      onChange={(event) => setReply(event.currentTarget.value)}
                      disabled={pending}
                    />
                  ) : null}
                  <Button
                    size="settings"
                    variant="native"
                    loading={pending}
                    loadingLabel="Connecting"
                    disabled={
                      pending || (authorization.codeInput && !reply.trim())
                    }
                    onPress={() =>
                      submitReply(authorization.codeInput ? reply : undefined)
                    }
                  >
                    Continue sign-in
                  </Button>
                </>
              ) : null}
              {authorization?.state === "prompt" ||
              authorization?.state === "manual_code" ? (
                <>
                  <ProviderConnectionField
                    label={authorization.message}
                    value={reply}
                    onChange={(event) => setReply(event.currentTarget.value)}
                    disabled={pending}
                  />
                  <Button
                    size="settings"
                    variant="native"
                    loading={pending}
                    loadingLabel="Connecting"
                    disabled={
                      pending || (!authorization.allowEmpty && !reply.trim())
                    }
                    onPress={() => submitReply(reply)}
                  >
                    Continue sign-in
                  </Button>
                </>
              ) : null}
              {authorization?.state === "select" ? (
                <ChoiceInput
                  label={authorization.message}
                  value={reply}
                  disabled={pending}
                  choices={authorization.options.map((option) => ({
                    value: option.id,
                    label: option.label,
                  }))}
                  onValueChange={submitReply}
                />
              ) : null}
              {authorization?.state === "error" ? (
                <Text tone="critical">{authorization.message}</Text>
              ) : null}
              {authorization?.state === "success" ? (
                <Text tone="positive">Provider connected.</Text>
              ) : null}
            </Stack>
          ) : null}
          {provider.connected && !adding ? (
            <Stack direction="row" justify="between" align="center">
              <Text size="caption" tone="subtle">
                Connected ·{" "}
                {provider.credentialType === "oauth" ? "Signed in" : "API key"}
              </Text>
              <Button
                size="settings"
                variant="native"
                disabled={pending}
                onPress={() => setConfirmDisconnect(true)}
              >
                Disconnect
              </Button>
            </Stack>
          ) : null}
        </>
      )}
    </ProviderConnectionModal>
  )
}

export function DeviceCodeSignIn({
  providerName,
  instructions,
  step,
  pending,
  error,
  onStart,
}: {
  readonly providerName: string
  readonly instructions: string | null | undefined
  readonly step: GatewayProviderAuthStep | null
  readonly pending: boolean
  readonly error: string | undefined
  readonly onStart: () => void
}) {
  if (step?.state === "authorize" && step.deviceCode)
    return (
      <DeviceCodePanel
        code={step.deviceCode}
        verificationUrl={step.url.startsWith("https://") ? step.url : null}
        openLabel={`Open ${providerName}`}
        status={
          error ?? `Waiting for you to approve the code in ${providerName}…`
        }
        note={instructions}
      />
    )
  if (step?.state === "success")
    return (
      <div role="status">
        <Text tone="subtle">{`Signed in to ${providerName}.`}</Text>
      </div>
    )
  const failure = step?.state === "error" ? step.message : error
  return (
    <Stack gap="relaxed">
      {failure ? (
        <div role="alert">
          <Text tone="critical">{failure}</Text>
        </div>
      ) : null}
      <Text>{`Sign in with your ${providerName} account to connect it to Outer.`}</Text>
      {instructions ? (
        <Text size="caption" tone="subtle">
          {instructions}
        </Text>
      ) : null}
      <ProviderConnectionActions>
        <Button
          size="card"
          variant="solid"
          disabled={pending}
          loading={pending}
          loadingLabel="Getting a code"
          onPress={onStart}
        >
          {failure ? "Try again" : `Connect ${providerName}`}
        </Button>
      </ProviderConnectionActions>
    </Stack>
  )
}
