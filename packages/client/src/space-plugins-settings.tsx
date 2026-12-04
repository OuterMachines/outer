import { useAction, useResource } from "@outer/constellation/react-dom"
import type { SpacePlugins } from "@outer/gate/contracts/user-plugins"
import {
  AddAccountDialog,
  Button,
  ChoiceInput,
  FormLoading,
  type PluginAccountKindView,
  SettingsGroup,
  SettingsRow,
  Stack,
  Text,
} from "@outer/ui-react"
import { useState } from "react"

import {
  OuterPluginsResource,
  PluginAccountsAction,
  PluginAccountSignInWatchResource,
  type PluginAccountSignInWatchInput,
} from "#internal/plugins"
import type { UserPluginAccountsChangeInput } from "@outer/gate/contracts/user-plugins"
import {
  PluginSettingFields,
  type SettingValue,
  type SettingsDraft,
} from "#plugins"
import { settingFieldsOf } from "#plugins-data"
import {
  type SpacePluginChange,
  SpacePluginChangeAction,
  SpacePluginsResource,
} from "#space-plugins-data"

type SpacePlugin = SpacePlugins["plugins"][number]
type SpacePluginAccount = NonNullable<SpacePlugin["account"]>
type SpacePluginAllowance = NonNullable<SpacePluginAccount["allow"]>
type AccountChange = Extract<SpacePluginChange, { readonly kind: "account" }>

const NO_ACCOUNT = ""

const IDLE_SIGN_IN_WATCH: PluginAccountSignInWatchInput = {
  pluginId: null,
  loginId: null,
  expiresAt: null,
}

const chosenOf = (account: SpacePluginAccount) =>
  account.login === null
    ? NO_ACCOUNT
    : (account.choices.find(
        (choice) =>
          choice.identity.toLowerCase() === account.login?.toLowerCase(),
      )?.accountId ?? NO_ACCOUNT)

const ADD_ACCOUNT = "add-account"

const defaultLabel = (account: SpacePluginAccount) => {
  const held = account.choices.find((choice) => choice.default)
  return held === undefined ? "Your default" : `Your default (${held.label})`
}

const accountChoices = (view: SpacePlugins, account: SpacePluginAccount) => [
  {
    value: NO_ACCOUNT,
    label: view.shared ? "None" : defaultLabel(account),
  },
  ...account.choices.map((choice) => ({
    value: choice.accountId,
    label:
      choice.label === choice.identity
        ? choice.label
        : `${choice.label} (${choice.identity})`,
  })),
  { value: ADD_ACCOUNT, label: "Add account…" },
]

const accountSummary = (plugin: SpacePlugin) => {
  const account = plugin.account
  if (account === null) return "Settings for this Space"
  if (account.allow !== undefined && account.allow !== null)
    return "Needs more access"
  return account.using?.label ?? account.reason ?? "No account"
}

function usePluginAccountSignIn(plugin: SpacePlugin) {
  const action = useAction(PluginAccountsAction)
  const latest = action.state.latest
  const busy = action.state.active.length > 0 || action.state.queued.length > 0
  const [started, setStarted] = useState<{ readonly before: typeof latest }>()
  const answered =
    started !== undefined && latest !== started.before ? latest : undefined
  const begun = answered?._tag === "succeeded" ? answered.value.signIn : null
  const watchInput: PluginAccountSignInWatchInput =
    begun?.step.state === "authorize"
      ? {
          pluginId: plugin.pluginId,
          loginId: begun.step.loginId,
          expiresAt: begun.step.expiresAt ?? null,
        }
      : IDLE_SIGN_IN_WATCH
  const watch = useResource(PluginAccountSignInWatchResource, watchInput)
  const watched =
    watchInput.loginId !== null &&
    (watch.status === "ready" || watch.status === "refreshing")
      ? watch.value
      : null
  const step = (watched ?? begun)?.step ?? null
  const accountId =
    answered?._tag === "succeeded" ? answered.value.accountId : null
  const done =
    answered?._tag === "succeeded" &&
    !busy &&
    (step === null || step.state === "success")
  const failure =
    answered?._tag === "expected-failure"
      ? answered.presentation.label
      : watchInput.loginId !== null && watch.status === "failed"
        ? "The sign-in could not continue. Start it again."
        : undefined
  const loginId = step !== null && "loginId" in step ? step.loginId : null
  const run = (change: UserPluginAccountsChangeInput) => {
    setStarted({ before: latest })
    action.execute({ version: 1, pluginId: plugin.pluginId, change })
  }
  return {
    busy,
    step,
    failure,
    done,
    accountId,
    run,
    answer: (value: string) => {
      if (loginId !== null)
        action.execute({
          version: 1,
          pluginId: plugin.pluginId,
          change: { action: "sign_in_continue", loginId, value },
        })
    },
    cancel: () => {
      if (loginId !== null && step?.state !== "success")
        action.execute({
          version: 1,
          pluginId: plugin.pluginId,
          change: { action: "sign_in_cancel", loginId },
        })
      setStarted(undefined)
    },
  }
}

function usePluginKinds(plugin: SpacePlugin) {
  const catalog = useResource(OuterPluginsResource, { version: 1 })
  return catalog.status === "ready" || catalog.status === "refreshing"
    ? (catalog.value.sections
        .flatMap((section) => section.plugins)
        .find((listing) => listing.pluginId === plugin.pluginId)?.accounts
        ?.kinds ?? [])
    : []
}

function SpacePluginAddAccount({
  plugin,
  onAdded,
  onClose,
}: {
  readonly plugin: SpacePlugin
  readonly onAdded: (accountId: string | null) => void
  readonly onClose: () => void
}) {
  const kinds = usePluginKinds(plugin)
  const signIn = usePluginAccountSignIn(plugin)
  const [reported, setReported] = useState(false)
  if (signIn.done && !reported) {
    setReported(true)
    onAdded(signIn.accountId)
  }
  if (kinds.length === 0 || signIn.done) return null
  return (
    <AddAccountDialog
      pluginName={plugin.displayName}
      kinds={kinds}
      pending={signIn.busy}
      error={signIn.failure}
      signIn={signIn.step}
      onPaste={(kindId, secret, fields) =>
        signIn.run({
          action: "add",
          kindId,
          secret,
          ...(Object.keys(fields).length > 0 ? { fields } : {}),
        })
      }
      onSignIn={(kindId) => signIn.run({ action: "sign_in", kindId })}
      onAnswer={signIn.answer}
      onClose={() => {
        signIn.cancel()
        onClose()
      }}
    />
  )
}

function SpacePluginAllow({
  plugin,
  account,
  allow,
}: {
  readonly plugin: SpacePlugin
  readonly account: SpacePluginAccount
  readonly allow: SpacePluginAllowance
}) {
  const kinds = usePluginKinds(plugin)
  const signIn = usePluginAccountSignIn(plugin)
  const [open, setOpen] = useState(false)
  const kind: PluginAccountKindView = kinds.find(
    (candidate) => candidate.kindId === allow.kindId,
  ) ?? {
    kindId: allow.kindId,
    label: `${plugin.displayName} account`,
    description: "",
    type: "oauth",
    instructions: null,
    command: null,
  }
  const start = () =>
    signIn.run({
      action: "sign_in",
      kindId: allow.kindId,
      ...(allow.accountId === null ? {} : { accountId: allow.accountId }),
    })
  const identity = account.using?.identity ?? account.login ?? "the account"
  return (
    <>
      <Button
        size="settings"
        variant="solid"
        disabled={signIn.busy}
        onPress={() => {
          setOpen(true)
          start()
        }}
      >
        {allow.label}
      </Button>
      {!open || signIn.done ? null : (
        <AddAccountDialog
          pluginName={plugin.displayName}
          kinds={[kind]}
          again={{ label: identity, kindId: allow.kindId }}
          title={allow.label}
          description={`${kind.owner?.displayName ?? kind.label}'s page opens for ${identity}, asking only for what ${plugin.displayName} needs, and it stays the same account. Sign in from Outer on this computer and leave the permissions ticked.`}
          quiet
          pending={signIn.busy}
          error={signIn.failure}
          signIn={signIn.step}
          onPaste={() => undefined}
          onSignIn={start}
          onAnswer={signIn.answer}
          onClose={() => {
            signIn.cancel()
            setOpen(false)
          }}
        />
      )}
    </>
  )
}

function SpacePluginAccountRows({
  view,
  plugin,
  account,
  pending,
  onChoose,
}: {
  readonly view: SpacePlugins
  readonly plugin: SpacePlugin
  readonly account: SpacePluginAccount
  readonly pending: boolean
  readonly onChoose: (accountId: string | null) => void
}) {
  const [adding, setAdding] = useState(false)
  const allow = account.allow ?? null
  const description =
    account.reason ??
    `Every Task in this Space uses ${account.using?.label ?? "your default"} for ${plugin.displayName}.`
  const chosen = chosenOf(account)
  return (
    <>
      {view.canChange ? (
        <ChoiceInput
          presentation="settings-page"
          label="Account"
          description={description}
          value={chosen}
          disabled={pending}
          choices={accountChoices(view, account)}
          onValueChange={(value) => {
            if (value === ADD_ACCOUNT) setAdding(true)
            else if (value !== chosen)
              onChoose(value === NO_ACCOUNT ? null : value)
          }}
        />
      ) : (
        <SettingsRow
          variant="page"
          title="Account"
          description={account.reason ?? `Set by ${view.owner}`}
          control={{ kind: "value", value: account.using?.label ?? "None" }}
        />
      )}
      {allow === null ? null : (
        <SettingsRow
          variant="page"
          title="Needs more access"
          description={`${account.using?.label ?? "This account"} has not allowed everything ${plugin.displayName} needs yet.`}
          wrapDescription
          control={
            view.canChange
              ? {
                  kind: "custom",
                  node: (
                    <SpacePluginAllow
                      plugin={plugin}
                      account={account}
                      allow={allow}
                    />
                  ),
                }
              : { kind: "value", value: `Ask ${view.owner}` }
          }
        />
      )}
      {adding ? (
        <SpacePluginAddAccount
          plugin={plugin}
          onAdded={(accountId) => {
            setAdding(false)
            if (accountId !== null) onChoose(accountId)
          }}
          onClose={() => setAdding(false)}
        />
      ) : null}
    </>
  )
}

function SpacePluginDetail({
  view,
  plugin,
  pending,
  error,
  onBack,
  onChange,
}: {
  readonly view: SpacePlugins
  readonly plugin: SpacePlugin
  readonly pending: boolean
  readonly error: string | undefined
  readonly onBack: () => void
  readonly onChange: (
    change:
      | AccountChange
      | {
          readonly kind: "settings"
          readonly values: Readonly<Record<string, SettingValue>>
        },
  ) => void
}) {
  const [draft, setDraft] = useState<SettingsDraft>({})
  const fields = settingFieldsOf(plugin)
  const account = plugin.account
  return (
    <Stack gap="normal">
      {error === undefined ? null : <Text tone="critical">{error}</Text>}
      {account === null ? null : (
        <SettingsGroup label={plugin.displayName} variant="page">
          <SpacePluginAccountRows
            view={view}
            plugin={plugin}
            account={account}
            pending={pending}
            onChoose={(accountId) => onChange({ kind: "account", accountId })}
          />
        </SettingsGroup>
      )}
      {fields.length === 0 ? null : (
        <PluginSettingFields
          label={account === null ? plugin.displayName : "Settings"}
          fields={fields}
          places={view.places}
          placesUnread={view.placesUnread}
          draft={draft}
          disabled={!view.canChange || pending}
          onChange={(key, value) => setDraft({ ...draft, [key]: value })}
        />
      )}
      <Stack direction="row" gap="tight">
        <Button size="settings" variant="ghost" onPress={onBack}>
          Back to plugins
        </Button>
        {view.canChange && Object.keys(draft).length > 0 ? (
          <Button
            size="settings"
            variant="solid"
            disabled={pending}
            onPress={() => {
              onChange({ kind: "settings", values: draft })
              setDraft({})
            }}
          >
            {pending ? "Saving…" : "Save"}
          </Button>
        ) : null}
      </Stack>
    </Stack>
  )
}

export function SpacePluginsSettings({
  space,
  plugin: opened,
}: {
  readonly space: string
  readonly plugin?: string | undefined
}) {
  const resource = useResource(SpacePluginsResource, { version: 1, space })
  const action = useAction(SpacePluginChangeAction)
  const [selected, setSelected] = useState(opened)
  const latest = action.state.latest
  const pending =
    action.state.active.length > 0 || action.state.queued.length > 0
  const read =
    resource.status === "ready" || resource.status === "refreshing"
      ? resource.value
      : undefined
  const [changedOver, setChangedOver] = useState({ latest, read })
  if (changedOver.latest !== latest) setChangedOver({ latest, read })
  const view =
    latest._tag === "succeeded" &&
    latest.value.space === space &&
    changedOver.read === read
      ? latest.value
      : read
  if (view === undefined)
    return resource.status === "failed" ? (
      <Text tone="critical">This Space's plugins could not be read.</Text>
    ) : (
      <FormLoading presentation="settings" />
    )
  const error =
    latest._tag === "expected-failure" ? latest.presentation.label : undefined
  const plugin = view.plugins.find((entry) => entry.pluginId === selected)
  if (plugin !== undefined)
    return (
      <SpacePluginDetail
        key={plugin.pluginId}
        view={view}
        plugin={plugin}
        pending={pending}
        error={error}
        onBack={() => setSelected(undefined)}
        onChange={(change) =>
          action.execute({
            version: 1,
            space,
            pluginId: plugin.pluginId,
            change,
          })
        }
      />
    )
  return (
    <Stack gap="normal">
      {view.canChange ? null : (
        <Text tone="subtle">
          {`${view.owner} owns this Space and sets its plugins' accounts and settings for every Task in it.`}
        </Text>
      )}
      {view.plugins.length === 0 ? (
        <Text tone="subtle">
          No plugin on in this Space has an account or settings to set.
        </Text>
      ) : null}
      {error === undefined ? null : <Text tone="critical">{error}</Text>}
      {view.plugins.length === 0 ? null : (
        <SettingsGroup label="Plugins" variant="page">
          {view.plugins.map((entry) => (
            <SettingsRow
              key={entry.pluginId}
              variant="page"
              title={entry.displayName}
              description={accountSummary(entry)}
              control={{ kind: "navigate" }}
              onPress={() => setSelected(entry.pluginId)}
            />
          ))}
        </SettingsGroup>
      )}
    </Stack>
  )
}
