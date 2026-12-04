import { useAction, useResource } from "@outer/constellation/react-dom"
import { managedSummaryDenial } from "@outer/gate/contracts/managed-policy"
import { ManagedControl, useManagedPolicySummary } from "#managed-control"
import {
  ManagedOrganizationGatewayAction,
  ManagedOrganizationPolicyAction,
  type ManagedOrganization,
  OuterManagedOrganizationsResource,
} from "#managed-policy-data"
import { useState } from "react"
import {
  AccountInviteDialog,
  Button,
  CodeInput,
  FormDialog,
  IconButton,
  NetworkAddressMark,
  SettingsGroup,
  SettingsGroupSkeleton,
  SettingsPage,
  SettingsRow,
  type SettingsRowControl,
  type SettingsSidebarSection,
  SettingsSkeleton,
  TextInput,
} from "@outer/ui-react"

import {
  APP_SETTINGS_SECTION_COPY,
  type AppSettingsRecord,
} from "#internal/app-settings-contract"
import {
  AppSettingsGeneralUpdateAction,
  OuterAppSettingsResource,
} from "#internal/app-settings"
import {
  OuterComputersResource,
  accountInviteRoutes,
  networkAddressRows,
} from "#internal/computers"
import {
  type MemberAccount,
  type MemberAccountChange,
  MemberAccountChangeAction,
  MemberAccountsRefreshAction,
  OuterMemberAccountsResource,
} from "#member-accounts-data"
import {
  AccountInviteCreateAction,
  OuterSignupPolicyResource,
  SignupPolicySetAction,
} from "#signup-policy-data"

const ORGANIZATION_POLICY_PLACEHOLDER = `{
  "schemaVersion": 1,
  "organization": { "name": "Example Corp" },
  "limits": { "permissions": { "maxChoice": "approve_for_me" } }
}`

const ADMINISTRATION_NAVIGATION: SettingsSidebarSection = {
  id: "admin-settings",
  label: "Administration",
  description: "Accounts, sign-up, and the web app",
  icon: "lock",
}

/** The settings navigation, with Administration added for an admin. */
export const useAppSettingsNavigation = (
  sections: ReadonlyArray<SettingsSidebarSection>,
): ReadonlyArray<SettingsSidebarSection> => {
  const resource = useResource(OuterSignupPolicyResource, { version: 1 })
  const admin =
    (resource.status === "ready" || resource.status === "refreshing") &&
    resource.value.access === "admin"
  return admin ? [...sections, ADMINISTRATION_NAVIGATION] : sections
}

const WEB_APP_OFF =
  "Serve web app is off, so the link won’t open in a browser yet. Turn it on under Network on this page."

const InviteSomeone = ({ allowed }: { readonly allowed: boolean }) => {
  const make = useAction(AccountInviteCreateAction)
  const computers = useResource(OuterComputersResource, { version: 1 })
  const settings = useResource(OuterAppSettingsResource, { version: 1 })
  const [open, setOpen] = useState(false)
  const [seen, setSeen] = useState<unknown>(make.state.latest)
  const made = make.state.latest
  const fresh = open && made !== seen
  const code =
    fresh && made._tag === "succeeded" ? made.value.invite.code : null
  const addresses =
    computers.status === "ready" || computers.status === "refreshing"
      ? computers.value.pairing.addresses
      : []
  const webApp =
    settings.status === "ready" || settings.status === "refreshing"
      ? settings.value.webApp
      : undefined
  return (
    <>
      <Button
        size="settings"
        variant="native"
        disabled={!allowed}
        onPress={() => {
          setSeen(made)
          setOpen(true)
          make.execute({ version: 1 })
        }}
      >
        Invite someone
      </Button>
      <AccountInviteDialog
        open={open}
        routes={accountInviteRoutes({ addresses }, code ?? "")}
        code={code}
        notice={
          webApp !== undefined && !webApp.serving ? WEB_APP_OFF : undefined
        }
        busy={make.state.active.length > 0 || make.state.queued.length > 0}
        error={
          fresh && made._tag === "expected-failure"
            ? made.presentation.label
            : undefined
        }
        onClose={() => setOpen(false)}
      />
    </>
  )
}

const CopyAddress = ({ address }: { readonly address: string }) => {
  const [copied, setCopied] = useState(false)
  return (
    <Button
      size="settings"
      variant="native"
      onPress={() => {
        void navigator.clipboard?.writeText(address).then(() => setCopied(true))
      }}
    >
      {copied ? "Copied" : "Copy"}
    </Button>
  )
}

const webAppControl = (
  webApp: AppSettingsRecord["webApp"],
  onChange: (checked: boolean) => void,
): SettingsRowControl =>
  webApp === undefined
    ? { kind: "value", value: "Desktop app only" }
    : webApp.unavailable === "development-build"
      ? { kind: "value", value: "Not in dev builds" }
      : { kind: "switch", checked: webApp.serving, onChange }

const NetworkSettingsGroup = ({
  field,
}: {
  readonly field: string | undefined
}) => {
  const resource = useResource(OuterAppSettingsResource, { version: 1 })
  const computers = useResource(OuterComputersResource, { version: 1 })
  const update = useAction(AppSettingsGeneralUpdateAction)
  const managed = useManagedPolicySummary()
  if (resource.status !== "ready" && resource.status !== "refreshing")
    return null
  const webApp = resource.value.webApp
  const addresses =
    computers.status === "ready" || computers.status === "refreshing"
      ? networkAddressRows(computers.value.pairing)
      : []
  return (
    <SettingsGroup label="Network" variant="page">
      {update.state.latest._tag === "expected-failure" ? (
        <p role="alert">The setting could not be saved. Please try again.</p>
      ) : null}
      <ManagedControl
        reason={managedSummaryDenial(
          managed,
          managed?.limits.webApp === false,
          "reaching Outer from a web browser",
        )}
      >
        <SettingsRow
          variant="page"
          highlighted={field === "serve-web-app"}
          title="Serve web app"
          description={
            webApp?.serving && webApp.url !== undefined
              ? `Open Outer in a browser at ${webApp.url}.`
              : "Let a browser open Outer from this computer."
          }
          control={webAppControl(webApp, (checked) =>
            update.execute({ version: 1, patch: { serveWebApp: checked } }),
          )}
        />
      </ManagedControl>
      {addresses.map((route) => (
        <SettingsRow
          key={route.id}
          variant="page"
          leading={<NetworkAddressMark encrypted={route.encrypted} />}
          title={route.label}
          description={route.address}
          control={{
            kind: "custom",
            node: <CopyAddress address={route.address} />,
          }}
        />
      ))}
    </SettingsGroup>
  )
}

const dayFormat = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  year: "numeric",
})

const dayOf = (timestamp: string) => dayFormat.format(new Date(timestamp))

const signInCount = (count: number) =>
  count === 1 ? "1 sign-in" : `${count} sign-ins`

const memberSummary = (account: MemberAccount) =>
  [
    account.role === "admin"
      ? "Admin"
      : account.access === "revoked"
        ? "Access revoked"
        : "Member",
    account.access === "active" && account.signIns > 0
      ? signInCount(account.signIns)
      : null,
    account.lastActiveAt !== null
      ? `Last active ${dayOf(account.lastActiveAt)}`
      : account.joinedAt !== null
        ? `Joined ${dayOf(account.joinedAt)}`
        : null,
  ]
    .filter((part) => part !== null)
    .join(" · ")

const RESET_PASSWORD_MAX = 1024

const ResetPasswordDialog = ({
  account,
  busy,
  error,
  onClose,
  onReset,
}: {
  readonly account: MemberAccount
  readonly busy: boolean
  readonly error: string | undefined
  readonly onClose: () => void
  readonly onReset: (password: string) => void
}) => {
  const [password, setPassword] = useState("")
  return (
    <FormDialog
      title={`Reset password for ${account.id}`}
      description="Every sign-in and paired device of theirs ends. Tell them the new password yourself."
      busy={busy}
      pending={busy}
      ready={password.length > 0}
      submitLabel="Reset password"
      pendingLabel="Resetting"
      error={error}
      onClose={onClose}
      onSubmit={() => onReset(password)}
    >
      <TextInput
        label="New password"
        secret
        value={password}
        maxLength={RESET_PASSWORD_MAX}
        disabled={busy}
        onValueChange={setPassword}
      />
    </FormDialog>
  )
}

const CONFIRM_COPY = {
  revoke:
    "Signs them out, unpairs their devices and stops their agents. Their Spaces and Tasks stay.",
  remove:
    "Deletes this account with its Spaces and Tasks. This can’t be undone.",
} as const

const MemberAccountRow = ({
  account,
  busy,
  field,
  onChange,
  onResetPassword,
}: {
  readonly account: MemberAccount
  readonly busy: boolean
  readonly field: string | undefined
  readonly onChange: (change: MemberAccountChange) => void
  readonly onResetPassword: () => void
}) => {
  const [confirming, setConfirming] = useState<"revoke" | "remove" | null>(null)
  const row = {
    variant: "page",
    highlighted: field === "members",
    title: account.id,
  } as const
  if (account.you || account.role === "admin")
    return (
      <SettingsRow
        {...row}
        description={memberSummary(account)}
        control={{ kind: "value", value: account.you ? "You" : "Admin" }}
      />
    )
  if (confirming !== null)
    return (
      <SettingsRow
        {...row}
        description={CONFIRM_COPY[confirming]}
        actions={
          <Button
            size="settings"
            variant="native"
            disabled={busy}
            onPress={() => setConfirming(null)}
          >
            Cancel
          </Button>
        }
        control={{
          kind: "custom",
          node: (
            <Button
              size="settings"
              variant="native"
              tone="critical"
              disabled={busy}
              label={
                confirming === "revoke"
                  ? `Confirm revoke access for ${account.id}`
                  : `Confirm remove ${account.id}`
              }
              onPress={() => {
                setConfirming(null)
                onChange({ kind: confirming, userId: account.id })
              }}
            >
              {confirming === "revoke" ? "Revoke access" : "Remove account"}
            </Button>
          ),
        }}
      />
    )
  return account.access === "active" ? (
    <SettingsRow
      {...row}
      description={memberSummary(account)}
      actions={
        <Button
          size="settings"
          variant="native"
          disabled={busy}
          label={`Reset password for ${account.id}`}
          onPress={onResetPassword}
        >
          Reset password
        </Button>
      }
      control={{
        kind: "custom",
        node: (
          <Button
            size="settings"
            variant="native"
            disabled={busy}
            label={`Revoke access for ${account.id}`}
            onPress={() => setConfirming("revoke")}
          >
            Revoke access
          </Button>
        ),
      }}
    />
  ) : (
    <SettingsRow
      {...row}
      description={memberSummary(account)}
      actions={
        <Button
          size="settings"
          variant="native"
          disabled={busy}
          label={`Remove ${account.id}`}
          onPress={() => setConfirming("remove")}
        >
          Remove account
        </Button>
      }
      control={{
        kind: "custom",
        node: (
          <Button
            size="settings"
            variant="native"
            disabled={busy}
            label={`Restore access for ${account.id}`}
            onPress={() => onChange({ kind: "restore", userId: account.id })}
          >
            Restore access
          </Button>
        ),
      }}
    />
  )
}

const MembersSettingsGroup = ({
  field,
}: {
  readonly field: string | undefined
}) => {
  const resource = useResource(OuterMemberAccountsResource, { version: 1 })
  const change = useAction(MemberAccountChangeAction)
  const refresh = useAction(MemberAccountsRefreshAction)
  const [resetting, setResetting] = useState<string | null>(null)
  const [submitted, setSubmitted] = useState<unknown>(null)
  const latest = change.state.latest
  const busy = change.state.active.length > 0 || change.state.queued.length > 0
  const failed = latest._tag === "expected-failure"
  const refreshing =
    refresh.state.active.length > 0 || refresh.state.queued.length > 0
  const refreshFailed =
    !refreshing && refresh.state.latest._tag === "expected-failure"
  if (resource.status === "pending")
    return (
      <SettingsSkeleton label="Loading members">
        <SettingsGroupSkeleton rows={[{ control: "button" }]} />
      </SettingsSkeleton>
    )
  if (resource.status !== "ready" && resource.status !== "refreshing")
    return (
      <SettingsGroup label="Members" variant="page">
        <p role="alert">
          The member list is unavailable. Reopen this page to try again.
        </p>
      </SettingsGroup>
    )
  const accounts = resource.value.accounts
  const settled = latest !== submitted && latest._tag === "succeeded"
  const resettingAccount = settled
    ? undefined
    : accounts.find(({ id }) => id === resetting)
  return (
    <SettingsGroup
      label="Members"
      variant="page"
      action={
        <IconButton
          icon="refresh"
          label="Refresh members"
          size="compact"
          disabled={refreshing || busy}
          onPress={() => refresh.execute({ version: 1 })}
        />
      }
    >
      {failed && resettingAccount === undefined ? (
        <p role="alert">{latest.presentation.label}</p>
      ) : refreshFailed ? (
        <p role="alert">
          The member list could not be refreshed. Please try again.
        </p>
      ) : null}
      {accounts.map((account) => (
        <MemberAccountRow
          key={account.id}
          account={account}
          busy={busy}
          field={field}
          onChange={(next) => change.execute({ version: 1, change: next })}
          onResetPassword={() => {
            setSubmitted(latest)
            setResetting(account.id)
          }}
        />
      ))}
      {resettingAccount !== undefined ? (
        <ResetPasswordDialog
          account={resettingAccount}
          busy={busy}
          error={
            failed && latest !== submitted
              ? latest.presentation.label
              : undefined
          }
          onClose={() => setResetting(null)}
          onReset={(password) => {
            setSubmitted(latest)
            change.execute({
              version: 1,
              change: {
                kind: "reset-password",
                userId: resettingAccount.id,
                password,
              },
            })
          }}
        />
      ) : null}
    </SettingsGroup>
  )
}

const computerStanding = (organization: ManagedOrganization) =>
  organization.thisComputer.owned
    ? `${organization.name} owns this computer, and its policy governs everything this computer does.`
    : organization.thisComputer.awaiting === "gateway"
      ? `${organization.name} asked to own this computer. It owns it once this computer's owner agrees.`
      : organization.thisComputer.awaiting === "admin"
        ? `This computer asked to join ${organization.name}. It joins once an admin agrees.`
        : `${organization.name} does not own this computer.`

const OrganizationGroup = ({
  organization,
}: {
  readonly organization: ManagedOrganization
}) => {
  const gateway = useAction(ManagedOrganizationGatewayAction)
  const policy = useAction(ManagedOrganizationPolicyAction)
  const [draft, setDraft] = useState<string>()
  const text = draft ?? organization.policyText ?? ""
  const busy = gateway.state.active.length > 0 || policy.state.active.length > 0
  const asked =
    organization.thisComputer.owned ||
    organization.thisComputer.awaiting !== null
  const failure =
    policy.state.latest._tag === "expected-failure"
      ? policy.state.latest.presentation.label
      : gateway.state.latest._tag === "expected-failure"
        ? gateway.state.latest.presentation.label
        : undefined
  return (
    <SettingsGroup label={organization.name} variant="page">
      {failure === undefined ? null : <p role="alert">{failure}</p>}
      {organization.blocked === null ? null : <p>{organization.blocked}</p>}
      <SettingsRow
        variant="page"
        title="This computer"
        description={computerStanding(organization)}
        control={{
          kind: "custom",
          node: (
            <Button
              size="settings"
              variant="native"
              disabled={busy}
              onPress={() =>
                gateway.execute({
                  version: 1,
                  collectiveContextId: organization.collectiveContextId,
                  computerId: organization.thisComputer.computerId,
                  enrolled: !asked,
                })
              }
            >
              {asked ? "Leave" : "Enroll"}
            </Button>
          ),
        }}
      />
      {organization.admin ? (
        <>
          <SettingsRow
            variant="page"
            title="Organization policy"
            description="What this organization's Spaces and the computers it owns must follow, as JSON."
            control={{
              kind: "custom",
              node: (
                <Button
                  size="settings"
                  variant="native"
                  disabled={busy || draft === undefined}
                  onPress={() =>
                    policy.execute({
                      version: 1,
                      collectiveContextId: organization.collectiveContextId,
                      policyText: text,
                    })
                  }
                >
                  Save policy
                </Button>
              ),
            }}
          />
          <CodeInput
            label="Organization policy JSON"
            value={text}
            disabled={busy}
            placeholder={ORGANIZATION_POLICY_PLACEHOLDER}
            onValueChange={setDraft}
          />
        </>
      ) : null}
    </SettingsGroup>
  )
}

const ManagedOrganizationGroups = () => {
  const organizations = useResource(OuterManagedOrganizationsResource, {
    version: 1,
  })
  return organizations.status === "ready" ||
    organizations.status === "refreshing" ? (
    <>
      {organizations.value.organizations.map((organization) => (
        <OrganizationGroup
          key={organization.collectiveContextId}
          organization={organization}
        />
      ))}
    </>
  ) : null
}

export function AdministrationSettingsPage({
  field,
}: {
  readonly field: string | undefined
}) {
  const resource = useResource(OuterSignupPolicyResource, { version: 1 })
  const action = useAction(SignupPolicySetAction)
  const managed = useManagedPolicySummary()
  const policy =
    resource.status === "ready" || resource.status === "refreshing"
      ? resource.value
      : undefined
  const saving =
    action.state.active.length > 0 || action.state.queued.length > 0
  const copy = APP_SETTINGS_SECTION_COPY["admin-settings"]
  return (
    <SettingsPage title={copy.title} description={copy.description}>
      <ManagedOrganizationGroups />
      {policy?.access === "admin" ? (
        <SettingsGroup label="Accounts" variant="page">
          {action.state.latest._tag === "expected-failure" ? (
            <p role="alert">
              The setting could not be saved. Please try again.
            </p>
          ) : null}
          <SettingsRow
            variant="page"
            highlighted={field === "invite"}
            title="Invite someone"
            description={
              policy.enabled
                ? "Make a one-time link that creates a member account on this Outer."
                : "Turn on Let invited people create accounts first."
            }
            control={{
              kind: "custom",
              node: <InviteSomeone allowed={policy.enabled} />,
            }}
          />
          <ManagedControl
            reason={managedSummaryDenial(
              managed,
              managed?.limits.selfSignup === false,
              "people making their own accounts",
            )}
          >
            <SettingsRow
              variant="page"
              highlighted={field === "self-signup"}
              title="Let invited people create accounts"
              description="Someone with an invite from you can create a member account on this Outer. While this is off, nobody can create an account."
              control={{
                kind: "switch",
                checked: policy.enabled,
                disabled: saving,
                onChange: (checked) =>
                  action.execute({ version: 1, enabled: checked }),
              }}
            />
          </ManagedControl>
        </SettingsGroup>
      ) : policy?.access === "not-admin" ? (
        <p>Only an admin of this Outer can change these settings.</p>
      ) : resource.status === "pending" ? (
        <SettingsSkeleton label="Loading administration settings">
          <SettingsGroupSkeleton
            rows={[{ control: "button" }, { control: "switch" }]}
          />
        </SettingsSkeleton>
      ) : (
        <p role="alert">
          Administration settings are unavailable. Reopen this page to try
          again.
        </p>
      )}
      {policy?.access === "admin" ? (
        <>
          <MembersSettingsGroup field={field} />
          <NetworkSettingsGroup field={field} />
        </>
      ) : null}
    </SettingsPage>
  )
}
