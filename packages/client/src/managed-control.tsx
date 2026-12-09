import { useResource } from "@outer/constellation/react-dom"
import type { OuterName } from "@outer/gate/contracts/addresses"
import {
  managedOrganizations,
  managedSupportUrl,
  type ManagedPolicySummary,
} from "@outer/gate/contracts/managed-policy"
import {
  LockedControl,
  ManagedByNotice,
  SettingsPageNotice,
} from "@outer/ui-react"
import type { ReactNode } from "react"

import { SpaceExecutionSettingsResource } from "#internal/space-thread"
import { OuterManagedPolicyResource } from "#managed-policy-data"

export function ManagedControl({
  reason,
  children,
}: {
  readonly reason: string | undefined
  readonly children: ReactNode
}) {
  return reason === undefined ? (
    children
  ) : (
    <LockedControl reason={reason}>{children}</LockedControl>
  )
}

export function ManagedNotice({
  summary,
}: {
  readonly summary: ManagedPolicySummary | null | undefined
}) {
  const organizations = managedOrganizations(summary ?? undefined)
  return organizations.length === 0 ? null : (
    <ManagedByNotice
      organizations={organizations}
      supportUrl={managedSupportUrl(summary ?? undefined)}
    />
  )
}

export function useManagedPolicySummary() {
  const state = useResource(OuterManagedPolicyResource, { version: 1 })
  return state.status === "ready" || state.status === "refreshing"
    ? state.value.summary
    : null
}

export function ManagedSettingsPages({
  children,
}: {
  readonly children: ReactNode
}) {
  const summary = useManagedPolicySummary()
  return (
    <SettingsPageNotice value={<ManagedNotice summary={summary} />}>
      {children}
    </SettingsPageNotice>
  )
}

export function ManagedSpaceSettingsPages({
  space,
  children,
}: {
  readonly space: OuterName
  readonly children: ReactNode
}) {
  const state = useResource(SpaceExecutionSettingsResource, { space })
  const summary =
    state.status === "ready" || state.status === "refreshing"
      ? state.value.managed
      : undefined
  return (
    <SettingsPageNotice value={<ManagedNotice summary={summary} />}>
      {children}
    </SettingsPageNotice>
  )
}
