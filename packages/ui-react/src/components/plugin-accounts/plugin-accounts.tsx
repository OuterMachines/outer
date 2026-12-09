import * as stylex from "@stylexjs/stylex"
import { Effect } from "effect"
import { useCallback, useState } from "react"
import { Button } from "#components/button/button"
import { Icon } from "#components/icon/icon"
import { CodeSnippet } from "#components/code-snippet/code-snippet"
import { InstructionText } from "#components/copyable-code/copyable-code"
import { FormDialog } from "#components/form-dialog/form-dialog"
import { ChoiceInput, TextInput } from "#components/form-field/form-field"
import {
  DeviceCodePanel,
  ProviderConnectionField,
} from "#components/provider-connections/provider-connections"
import {
  PhoneNumberField,
  phoneNumberE164,
} from "#components/phone-number-field/phone-number-field"
import { PopupMenu } from "#components/popup-menu/popup-menu"
import { SettingsGroup } from "#components/settings-group/settings-group"
import { SettingsRow } from "#components/settings-row/settings-row"
import { StatusBadge } from "#components/status-badge/status-badge"
import { Text } from "#components/text/text"
import { styles as s } from "#components/plugin-accounts/plugin-accounts.stylex"
import { styles as card } from "#components/toggle-list/toggle-list.stylex"
import { styles as link } from "#components/provider-connections/provider-connections.stylex"

export type PluginAccountRowView = {
  readonly accountId: string
  readonly identity: string
  readonly label: string
  readonly added: string
  readonly default: boolean
  readonly problem: string | null
  readonly repair: string | null
  readonly covers: string | null
  readonly keptOn: string | null
  readonly usedBy: ReadonlyArray<{
    readonly agent: string
    readonly name: string
  }>
  readonly lastLogin: boolean
  readonly usedIn: ReadonlyArray<{
    readonly space: string
    readonly name: string
    readonly chosen: boolean
  }>
}

type PluginAccountFieldView = {
  readonly key: string
  readonly label: string
  readonly placeholder: string | null
  readonly description: string | null
  readonly format?: "phone" | null
}

export type PluginAccountKindView = {
  readonly kindId: string
  readonly label: string
  readonly description: string
  readonly type: "api_key" | "token" | "oauth" | "device_code"
  readonly instructions: string | null
  readonly command: string | null
  readonly fields?: ReadonlyArray<PluginAccountFieldView>
  readonly commitIdentity?: boolean
  readonly owner?: {
    readonly pluginId: string
    readonly displayName: string
  }
}

export type PluginAccountSignInStepView =
  | {
      readonly state: "authorize"
      readonly url: string
      readonly instructions?: string
      readonly deviceCode?: string
    }
  | {
      readonly state: "prompt" | "manual_code"
      readonly message: string
      readonly placeholder?: string
      readonly allowEmpty?: boolean
    }
  | {
      readonly state: "select"
      readonly message: string
      readonly options: ReadonlyArray<{
        readonly id: string
        readonly label: string
      }>
    }
  | { readonly state: "success" }
  | { readonly state: "error"; readonly message: string }

export const accountKindService = (kind: PluginAccountKindView) =>
  kind.owner?.displayName ?? kind.label.replace(/ sign-in$/iu, "")

export const accountKindPastes = (kind: PluginAccountKindView) =>
  kind.type === "api_key" || kind.type === "token"

export const accountKindAsksSecret = (kind: PluginAccountKindView) =>
  accountKindPastes(kind) && kind.commitIdentity !== true

export const accountKindSecret = (
  kind: PluginAccountKindView,
  secret: string,
  filled: Readonly<Record<string, string>>,
) =>
  kind.commitIdentity === true
    ? `${filled.name ?? ""} <${filled.email ?? ""}>`.trim()
    : secret.trim()

function accountDescription(account: PluginAccountRowView) {
  if (account.problem !== null) return account.problem
  const identity = account.identity === account.label ? [] : [account.identity]
  return [
    ...identity,
    account.added,
    ...(account.covers === null ? [] : [account.covers]),
    ...(account.keptOn === null ? [] : [`Kept on ${account.keptOn}`]),
  ].join(" · ")
}

export function PluginAccountsGroup({
  accounts,
  pending,
  addLabel = "Add account",
  onAdd,
  onRepair,
  onMakeDefault,
  onRename,
  onRemove,
}: {
  readonly accounts: ReadonlyArray<PluginAccountRowView>
  readonly pending: boolean
  readonly addLabel?: string
  readonly onAdd: () => void
  readonly onRepair: (account: PluginAccountRowView) => void
  readonly onMakeDefault: (accountId: string) => void
  readonly onRename: (account: PluginAccountRowView) => void
  readonly onRemove: (account: PluginAccountRowView) => void
}) {
  return (
    <SettingsGroup label="Accounts" variant="page">
      {accounts.map((account) => (
        <SettingsRow
          key={account.accountId}
          title={account.default ? `${account.label} · Default` : account.label}
          description={accountDescription(account)}
          variant="page"
          control={{
            kind: "custom",
            node: (
              <span {...stylex.props(s.controls)}>
                {account.problem === null ? (
                  <StatusBadge signal="complete" label="Connected" />
                ) : (
                  <>
                    <StatusBadge signal="error" label="Not working" />
                    {account.repair === null ? null : (
                      <Button
                        size="settings"
                        variant="native"
                        disabled={pending}
                        onPress={() => onRepair(account)}
                      >
                        {account.repair}
                      </Button>
                    )}
                  </>
                )}
                <PopupMenu
                  label={`${account.label} actions`}
                  triggerIcon="more"
                  presentation="row"
                  disabled={pending}
                  items={[
                    ...(account.default
                      ? []
                      : [
                          {
                            id: "default",
                            label: "Make default",
                            icon: "check" as const,
                            onPress: () => onMakeDefault(account.accountId),
                          },
                        ]),
                    {
                      id: "rename",
                      label: "Rename label",
                      icon: "edit",
                      onPress: () => onRename(account),
                    },
                    {
                      id: "remove",
                      label: "Remove",
                      icon: "trash",
                      onPress: () => onRemove(account),
                    },
                  ]}
                />
              </span>
            ),
          }}
        />
      ))}
      <SettingsRow
        title={addLabel}
        description={
          accounts.length === 0
            ? "The first account you add is the default."
            : undefined
        }
        variant="page"
        control={{ kind: "navigate" }}
        onPress={pending ? undefined : onAdd}
      />
    </SettingsGroup>
  )
}

export const articled = (name: string) =>
  /^[aeiou]/iu.test(name) ? `an ${name}` : `a ${name}`

const COPIED_CONFIRMATION = "1500 millis"

function PluginAccountCommand({
  command,
  instructions,
}: {
  readonly command: string
  readonly instructions: string | null
}) {
  const [copied, setCopied] = useState(false)
  const expireCopied = useCallback(
    (holder: HTMLSpanElement | null) => {
      if (holder === null || !copied) return undefined
      const fiber = Effect.runFork(
        Effect.sleep(COPIED_CONFIRMATION).pipe(
          Effect.andThen(Effect.sync(() => setCopied(false))),
        ),
      )
      return () => fiber.interruptUnsafe()
    },
    [copied],
  )
  return (
    <div {...stylex.props(card.sectionList, s.commandCard)}>
      <div {...stylex.props(card.cardBody)}>
        {instructions ? (
          <Text size="caption" tone="subtle">
            {instructions.split("`").map((part, index) =>
              index % 2 === 1 ? (
                <code key={index} {...stylex.props(s.inlineCode)}>
                  {part}
                </code>
              ) : (
                part
              ),
            )}
          </Text>
        ) : null}
        <span {...stylex.props(s.command)}>
          <CodeSnippet label="Command">{command}</CodeSnippet>
        </span>
        <span ref={expireCopied}>
          <Button
            size="settings"
            variant="native"
            label="Copy the command"
            onPress={() => {
              Effect.runFork(
                Effect.tryPromise(() =>
                  navigator.clipboard.writeText(command),
                ).pipe(
                  Effect.andThen(Effect.sync(() => setCopied(true))),
                  Effect.ignore,
                ),
              )
            }}
          >
            {copied ? "Copied" : "Copy command"}
          </Button>
        </span>
      </div>
    </div>
  )
}

export function PluginAccountGuide({
  kind,
  signIn,
  quiet = false,
}: {
  readonly kind: PluginAccountKindView
  readonly signIn: PluginAccountSignInStepView | null
  readonly quiet?: boolean
}) {
  const command = accountKindPastes(kind) ? kind.command : null
  return (
    <>
      {quiet ? null : command === null ? (
        kind.instructions ? (
          <InstructionText tone="muted" text={kind.instructions} />
        ) : null
      ) : (
        <PluginAccountCommand
          command={command}
          instructions={kind.instructions}
        />
      )}
      {signIn?.state === "authorize" && signIn.deviceCode !== undefined ? (
        <DeviceCodePanel
          code={signIn.deviceCode}
          verificationUrl={
            signIn.url.startsWith("https://") ? signIn.url : null
          }
          openLabel={`Open ${accountKindService(kind)}`}
          status={`Waiting for you to approve the code in ${accountKindService(kind)}…`}
          note={signIn.instructions}
        />
      ) : null}
      {!quiet &&
      signIn?.state === "authorize" &&
      signIn.deviceCode === undefined &&
      signIn.instructions !== undefined ? (
        <InstructionText tone="muted" text={signIn.instructions} />
      ) : null}
      {signIn?.state === "authorize" &&
      signIn.deviceCode === undefined &&
      opensInBrowser(signIn.url) ? (
        <a
          href={signIn.url}
          target="_blank"
          rel="noreferrer"
          {...stylex.props(link.deviceCodeLink)}
        >
          {`Open ${accountKindService(kind)}'s sign-in page`}{" "}
          <Icon name="external" size={12} tone="inherit" />
        </a>
      ) : null}
    </>
  )
}

const OUTER_SIGN_IN_PAGE = /^\/gateway\/v1\/sign-in\/[^/]+\/form$/u

function opensInBrowser(url: string) {
  if (!URL.canParse(url)) return false
  const parsed = new URL(url)
  return (
    parsed.protocol === "https:" ||
    (parsed.protocol === "http:" && OUTER_SIGN_IN_PAGE.test(parsed.pathname))
  )
}

export function accountFieldValue(
  field: Pick<PluginAccountFieldView, "format">,
  value: string | undefined,
) {
  const text = (value ?? "").trim()
  return field.format === "phone" ? (phoneNumberE164(text) ?? "") : text
}

export function AddAccountDialog({
  pluginName,
  kinds,
  initialKind,
  again,
  title,
  description,
  quiet,
  pending,
  error,
  signIn,
  onPaste,
  onSignIn,
  onAnswer,
  onClose,
}: {
  readonly pluginName: string
  readonly kinds: ReadonlyArray<PluginAccountKindView>
  readonly initialKind?: string | undefined
  readonly again?: { readonly label: string; readonly kindId: string }
  readonly title?: string
  readonly description?: string
  readonly quiet?: boolean
  readonly pending: boolean
  readonly error?: string
  readonly signIn: PluginAccountSignInStepView | null
  readonly onPaste: (
    kindId: string,
    secret: string,
    fields: Readonly<Record<string, string>>,
  ) => void
  readonly onSignIn: (kindId: string) => void
  readonly onAnswer: (value: string) => void
  readonly onClose: () => void
}) {
  const offered =
    again === undefined
      ? kinds
      : kinds.filter((kind) => kind.kindId === again.kindId)
  const [chosen, setChosen] = useState(
    offered.find((kind) => kind.kindId === initialKind)?.kindId ??
      offered[0]?.kindId,
  )
  const [secret, setSecret] = useState("")
  const [answered, setAnswered] = useState({ question: "", value: "" })
  const [values, setValues] = useState<Readonly<Record<string, string>>>({})
  const kind = offered.find((candidate) => candidate.kindId === chosen)
  const pastes = kind !== undefined && accountKindPastes(kind)
  const fields = pastes ? (kind.fields ?? []) : []
  const filled = Object.fromEntries(
    fields.map((field) => [
      field.key,
      accountFieldValue(field, values[field.key]),
    ]),
  )
  const asking =
    signIn?.state === "prompt" ||
    signIn?.state === "manual_code" ||
    signIn?.state === "select"
      ? signIn
      : null
  const question = asking === null ? "" : `${asking.state}:${asking.message}`
  const answer = answered.question === question ? answered.value : ""
  const setAnswer = (value: string) => setAnswered({ question, value })
  const waiting = signIn?.state === "authorize"
  const failure = signIn?.state === "error" ? signIn.message : error
  const ready =
    kind !== undefined &&
    (pastes
      ? (!accountKindAsksSecret(kind) || secret.trim().length > 0) &&
        fields.every((field) => (filled[field.key] ?? "").length > 0)
      : asking !== null
        ? asking.state === "select" ||
          answer.trim().length > 0 ||
          (asking.state === "prompt" && asking.allowEmpty === true)
        : !waiting)
  return (
    <FormDialog
      title={
        title ??
        (again === undefined
          ? `Add ${articled(kind?.owner?.displayName ?? pluginName)} account`
          : pastes
            ? `Replace ${again.label}'s ${kind?.label ?? "secret"}`
            : `Sign in to ${again.label} again`)
      }
      description={description ?? kind?.description}
      busy={pending}
      pending={pending}
      ready={ready}
      submitLabel={
        pastes
          ? again === undefined
            ? "Add account"
            : "Replace"
          : asking !== null
            ? "Continue"
            : waiting
              ? "Waiting for sign-in"
              : `Sign in with ${kind === undefined ? pluginName : accountKindService(kind)}`
      }
      pendingLabel={pastes ? "Checking" : "Signing in"}
      error={failure}
      onClose={onClose}
      onSubmit={() => {
        if (kind === undefined) return
        if (pastes)
          onPaste(kind.kindId, accountKindSecret(kind, secret, filled), filled)
        else if (asking !== null) onAnswer(answer.trim())
        else onSignIn(kind.kindId)
      }}
    >
      {offered.length > 1 ? (
        <div
          {...stylex.props(s.methods)}
          role="radiogroup"
          aria-label="Kinds of account"
        >
          {offered.map((option) => (
            <button
              key={option.kindId}
              type="button"
              role="radio"
              aria-checked={chosen === option.kindId}
              disabled={pending || waiting}
              {...stylex.props(
                s.method,
                chosen === option.kindId && s.selected,
              )}
              onClick={() => {
                setChosen(option.kindId)
                setSecret("")
                setValues({})
              }}
            >
              <span {...stylex.props(s.methodLabel)}>{option.label}</span>
              <span {...stylex.props(s.methodText)}>{option.description}</span>
            </button>
          ))}
        </div>
      ) : null}
      {kind === undefined ? null : (
        <PluginAccountGuide kind={kind} signIn={signIn} quiet={quiet} />
      )}
      {pastes && accountKindAsksSecret(kind) ? (
        <ProviderConnectionField
          label={kind.label}
          secret
          placeholder={`Paste your ${kind.type === "api_key" ? "key" : "token"}`}
          autoComplete="off"
          spellCheck={false}
          value={secret}
          disabled={pending}
          onChange={(event) => setSecret(event.currentTarget.value)}
        />
      ) : null}
      {fields.map((field) =>
        field.format === "phone" ? (
          <PhoneNumberField
            key={field.key}
            label={field.label}
            placeholder={field.placeholder ?? undefined}
            description={field.description ?? undefined}
            value={values[field.key] ?? ""}
            disabled={pending}
            onValueChange={(value) =>
              setValues((current) => ({ ...current, [field.key]: value }))
            }
          />
        ) : (
          <ProviderConnectionField
            key={field.key}
            label={field.label}
            placeholder={field.placeholder ?? undefined}
            description={field.description ?? undefined}
            autoComplete="off"
            spellCheck={false}
            value={values[field.key] ?? ""}
            disabled={pending}
            onChange={(event) => {
              const value = event.currentTarget.value
              setValues((current) => ({ ...current, [field.key]: value }))
            }}
          />
        ),
      )}
      {asking !== null && asking.state !== "select" ? (
        <ProviderConnectionField
          label={asking.message}
          placeholder={asking.placeholder}
          value={answer}
          disabled={pending}
          onChange={(event) => setAnswer(event.currentTarget.value)}
        />
      ) : null}
      {asking?.state === "select" ? (
        <ChoiceInput
          label={asking.message}
          value={answer}
          disabled={pending}
          choices={asking.options.map((option) => ({
            value: option.id,
            label: option.label,
          }))}
          onValueChange={setAnswer}
        />
      ) : null}
    </FormDialog>
  )
}

export const listed = (names: ReadonlyArray<string>) =>
  names.length < 2
    ? (names[0] ?? "")
    : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`

export function RemoveAccountDialog({
  pluginName,
  account,
  nextDefault,
  pending,
  onRemove,
  onClose,
}: {
  readonly pluginName: string
  readonly account: PluginAccountRowView
  readonly nextDefault: string | null
  readonly pending: boolean
  readonly onRemove: () => void
  readonly onClose: () => void
}) {
  const chosen = account.usedIn
    .filter((use) => use.chosen)
    .map((use) => use.name || use.space)
  const defaulted = account.usedIn
    .filter((use) => !use.chosen)
    .map((use) => use.name || use.space)
  const agents = account.usedBy.map((use) => use.name || use.agent)
  return (
    <FormDialog
      title={`Remove ${account.label}?`}
      description={`Outer forgets this ${pluginName} account and its secret.`}
      busy={pending}
      pending={pending}
      ready
      submitLabel="Remove"
      pendingLabel="Removing"
      onClose={onClose}
      onSubmit={onRemove}
    >
      {chosen.length === 0 ? null : (
        <Text>
          {`${listed(chosen)} ${chosen.length === 1 ? "uses" : "use"} this account, so ${pluginName} stops working there until you choose another account in ${chosen.length === 1 ? "its" : "their"} settings.`}
        </Text>
      )}
      {defaulted.length === 0 ? null : (
        <Text>
          {nextDefault === null
            ? `${listed(defaulted)} ${defaulted.length === 1 ? "uses" : "use"} it as your only ${pluginName} account, so ${pluginName} stops working there until you add another.`
            : `${listed(defaulted)} ${defaulted.length === 1 ? "uses" : "use"} your default, which becomes ${nextDefault}.`}
        </Text>
      )}
      {agents.length === 0 ? null : (
        <Text>
          {`${agents.length === 1 ? "The agent" : "The agents"} ${listed(agents)} chose this account, so ${agents.length === 1 ? "its" : "their"} harnesses stop signing in with ${account.added} until you choose another account on ${agents.length === 1 ? "its page" : "their pages"} in Agents.`}
        </Text>
      )}
      {account.lastLogin ? (
        <Text>
          {`It is your only ${account.added}, so harnesses that sign in with it stop working until you add another here.`}
        </Text>
      ) : null}
    </FormDialog>
  )
}

export function AccountLabelDialog({
  label,
  pending,
  onSave,
  onClose,
}: {
  readonly label: string
  readonly pending: boolean
  readonly onSave: (label: string) => void
  readonly onClose: () => void
}) {
  const [draft, setDraft] = useState(label)
  return (
    <FormDialog
      title="Rename label"
      description="The label shows on the account's row; the account stays the same."
      busy={pending}
      pending={pending}
      ready={draft.trim().length > 0 && draft.trim() !== label}
      submitLabel="Save"
      pendingLabel="Saving"
      onClose={onClose}
      onSubmit={() => onSave(draft.trim())}
    >
      <TextInput label="Label" value={draft} onValueChange={setDraft} />
    </FormDialog>
  )
}

export function PluginAccountsConsentDialog({
  pluginName,
  families,
  pending = false,
  onAllow,
  onDecline,
}: {
  readonly pluginName: string
  readonly families: ReadonlyArray<string>
  readonly pending?: boolean
  readonly onAllow: () => void
  readonly onDecline: () => void
}) {
  return (
    <FormDialog
      title={`${pluginName} will use your ${listed(families)} accounts`}
      description={`In each Space, ${pluginName} uses the account that Space chooses in its settings.`}
      busy={pending}
      pending={pending}
      ready
      submitLabel="Allow"
      pendingLabel="Allowing"
      cancelButton={false}
      secondaryAction={
        <Button size="card" disabled={pending} onPress={onDecline}>
          Don't allow
        </Button>
      }
      onClose={onDecline}
      onSubmit={onAllow}
    >
      <Text>
        {`Outer adds the account's token at the proxy, so ${pluginName} and your agents never see it. You can choose a different account for ${pluginName} in any Space's settings.`}
      </Text>
    </FormDialog>
  )
}
