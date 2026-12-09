import { managedCapabilityDenial } from "@outer/gate/contracts/managed-policy"
import { OUTER_DEV_MANAGED_POLICY_PATH } from "@outer/gate/managed-policy-file"
import { app } from "electron"
import {
  type DesktopMachinePolicy,
  readDesktopMachinePolicy,
} from "@main/services/machine-policy-read"

let held: DesktopMachinePolicy | undefined

export function desktopMachinePolicy(): DesktopMachinePolicy {
  held ??= readDesktopMachinePolicy({
    platform: process.platform,
    devOverridePath: app.isPackaged
      ? undefined
      : process.env[OUTER_DEV_MANAGED_POLICY_PATH],
  })
  return held
}

export function desktopManagedDocument() {
  const policy = desktopMachinePolicy()
  return policy.kind === "loaded" ? policy.document : undefined
}

export function desktopManagedUpdateReason() {
  const document = desktopManagedDocument()
  return document?.limits?.updates === undefined
    ? undefined
    : `${document.organization.name}'s policy sets how Outer updates.`
}

export function desktopManagedWebAppReason() {
  const document = desktopManagedDocument()
  return document?.limits?.network?.webApp === false
    ? managedCapabilityDenial(
        document.organization.name,
        "reaching Outer from a web browser",
      )
    : null
}

export function desktopManagedReleaseServerReason() {
  const document = desktopManagedDocument()
  return document?.limits?.releaseServer === undefined &&
    document?.limits?.updates?.feedUrl === undefined
    ? undefined
    : `${document.organization.name}'s policy sets where Outer updates from.`
}
