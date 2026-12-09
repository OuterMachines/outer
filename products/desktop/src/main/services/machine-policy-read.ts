import { execFileSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"

import {
  decodeMachinePolicyText,
  decodeWindowsPolicyQuery,
  MACOS_MANAGED_PREFERENCES_PATH,
  machinePolicyFilePath,
  MachinePolicyError,
  type MachinePolicySourceText,
} from "@outer/gate/managed-policy-file"
import {
  WINDOWS_POLICY_KEY,
  WINDOWS_POLICY_VALUE,
} from "@outer/gate/managed-policy-templates"
import type { ManagedPolicyDocument } from "@outer/gate/contracts/managed-policy"
import { Cause, Effect, Exit, Predicate } from "effect"

export type DesktopMachinePolicy =
  | { readonly kind: "none" }
  | { readonly kind: "loaded"; readonly document: ManagedPolicyDocument }
  | { readonly kind: "refused"; readonly message: string }

const refusedRead = (source: string, reason: string, cause: Error) =>
  new MachinePolicyError({ source, reason, cause })

function fileSource(path: string): MachinePolicySourceText | null {
  if (!existsSync(path)) return null
  try {
    return { source: path, text: readFileSync(path, "utf8") }
  } catch (cause) {
    throw refusedRead(
      path,
      "the file cannot be read",
      cause instanceof Error ? cause : new Error(String(cause)),
    )
  }
}

function profileSource(path: string): MachinePolicySourceText | null {
  if (!existsSync(path)) return null
  try {
    return {
      source: path,
      text: execFileSync(
        "/usr/bin/plutil",
        ["-convert", "json", "-o", "-", path],
        { encoding: "utf8" },
      ),
    }
  } catch (cause) {
    throw refusedRead(
      path,
      "the device profile cannot be read",
      cause instanceof Error ? cause : new Error(String(cause)),
    )
  }
}

function registrySource(): MachinePolicySourceText | null {
  const source = `${WINDOWS_POLICY_KEY}\\${WINDOWS_POLICY_VALUE}`
  let output: string
  try {
    output = execFileSync(
      "reg.exe",
      ["query", WINDOWS_POLICY_KEY, "/v", WINDOWS_POLICY_VALUE],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    )
  } catch (cause) {
    if (Predicate.hasProperty(cause, "status") && cause.status === 1)
      return null
    throw refusedRead(
      source,
      "the registry could not be read",
      cause instanceof Error ? cause : new Error(String(cause)),
    )
  }
  const text = decodeWindowsPolicyQuery(output)
  return text === null ? null : { source, text }
}

export function readDesktopMachinePolicy(input: {
  readonly platform: NodeJS.Platform
  readonly devOverridePath: string | undefined
}): DesktopMachinePolicy {
  try {
    const override =
      input.devOverridePath === undefined
        ? null
        : fileSource(input.devOverridePath)
    if (input.devOverridePath !== undefined && override === null)
      throw new MachinePolicyError({
        source: input.devOverridePath,
        reason: "no file is there",
      })
    const native =
      input.devOverridePath !== undefined
        ? null
        : input.platform === "darwin"
          ? profileSource(MACOS_MANAGED_PREFERENCES_PATH)
          : input.platform === "win32"
            ? registrySource()
            : null
    const file =
      input.devOverridePath !== undefined
        ? override
        : fileSource(machinePolicyFilePath(input.platform))
    const [only, second] = [native, file].filter((source) => source !== null)
    if (only === undefined) return { kind: "none" }
    if (second !== undefined)
      throw new MachinePolicyError({
        source: only.source,
        reason: `a machine policy is also installed at ${second.source}, and only one may be`,
      })
    const decoded = Effect.runSyncExit(decodeMachinePolicyText(only))
    if (Exit.isSuccess(decoded))
      return { kind: "loaded", document: decoded.value }
    throw Cause.squash(decoded.cause)
  } catch (cause) {
    return {
      kind: "refused",
      message: cause instanceof Error ? cause.message : String(cause),
    }
  }
}
