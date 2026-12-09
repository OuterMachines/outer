import {
  decodeManagedPolicyDocument,
  managedSettingsProblems,
  type ManagedPolicyDocument,
} from "@outer/gate/contracts/managed-policy"
import {
  WINDOWS_POLICY_KEY,
  WINDOWS_POLICY_VALUE,
} from "@outer/gate/managed-policy-templates"
import { canonicalJson } from "@outer/utils/canonical-json"
import { Cause, Data, Effect, Exit, FileSystem, Schema, Stream } from "effect"
import { makeExplicitProcessEnvironment } from "@outer/process-environment/host"
import {
  makeProjectedCommand,
  spawnProjectedCommand,
} from "@outer/process-environment/process"
import * as Crypto from "@outer/utils/crypto"

export const OUTER_DEV_MANAGED_POLICY_PATH = "OUTER_DEV_MANAGED_POLICY_PATH"
export const MACOS_MANAGED_PREFERENCES_PATH =
  "/Library/Managed Preferences/ai.outer.desktop.plist"
const PLUTIL = "/usr/bin/plutil"

export function machinePolicyFilePath(platform: string) {
  return platform === "darwin"
    ? "/Library/Application Support/Outer/policy.json"
    : platform === "win32"
      ? "C:\\Program Files\\Outer\\policy.json"
      : "/etc/outer/policy.json"
}

export class MachinePolicyError extends Data.TaggedError("MachinePolicyError")<{
  readonly source: string
  readonly reason: string
  readonly cause?: unknown
}> {
  override get message() {
    return `Outer cannot use the machine policy at ${this.source}: ${this.reason}. It will not start until the policy is fixed or removed.`
  }
}

export type MachinePolicySourceText = {
  readonly source: string
  readonly text: string
}

export type MachinePolicy = {
  readonly source: string
  readonly document: ManagedPolicyDocument
  readonly fingerprint: string
}

const parseJson = Schema.decodeUnknownExit(
  Schema.fromJsonString(Schema.Unknown),
)

export function decodeMachinePolicyText(input: MachinePolicySourceText) {
  return Effect.gen(function* () {
    const parsed = parseJson(input.text)
    if (Exit.isFailure(parsed))
      return yield* new MachinePolicyError({
        source: input.source,
        reason: "it is not valid JSON",
        cause: Cause.squash(parsed.cause),
      })
    const decoded = decodeManagedPolicyDocument(parsed.value)
    if (Exit.isSuccess(decoded)) {
      const [problem] = managedSettingsProblems(decoded.value)
      return problem === undefined
        ? decoded.value
        : yield* new MachinePolicyError({
            source: input.source,
            reason: problem,
            cause: problem,
          })
    }
    const cause = Cause.squash(decoded.cause)
    return yield* new MachinePolicyError({
      source: input.source,
      reason: `it does not match the policy format (${
        Schema.isSchemaError(cause)
          ? cause.message.replace(/\s*\n\s*/gu, " ")
          : "unknown problem"
      })`,
      cause,
    })
  })
}

export function managedPolicyFingerprint(document: ManagedPolicyDocument) {
  return Effect.gen(function* () {
    const crypto = yield* Crypto.Crypto
    const digest = yield* crypto.digest(
      "SHA-256",
      new TextEncoder().encode(canonicalJson(document)),
    )
    return `sha256:${Array.from(new Uint8Array(digest), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join("")}`
  })
}

export function readMachinePolicyFile(path: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const found = yield* fileSystem.exists(path).pipe(
      Effect.mapError(
        (cause) =>
          new MachinePolicyError({
            source: path,
            reason: "the file cannot be checked",
            cause,
          }),
      ),
    )
    if (!found) return null
    const text = yield* fileSystem.readFileString(path).pipe(
      Effect.mapError(
        (cause) =>
          new MachinePolicyError({
            source: path,
            reason: "the file cannot be read",
            cause,
          }),
      ),
    )
    return { source: path, text } satisfies MachinePolicySourceText
  })
}

export function readMachinePolicyProfile(path: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const found = yield* fileSystem.exists(path).pipe(
      Effect.mapError(
        (cause) =>
          new MachinePolicyError({
            source: path,
            reason: "the device profile cannot be checked",
            cause,
          }),
      ),
    )
    if (!found) return null
    const text = yield* makeExplicitProcessEnvironment({
      purpose: "plutil",
      environment: {},
    }).pipe(
      Effect.flatMap((environmentProjection) =>
        Effect.scoped(
          spawnProjectedCommand(
            makeProjectedCommand(
              PLUTIL,
              ["-convert", "json", "-o", "-", path],
              { environmentProjection },
            ),
          ).pipe(
            Effect.flatMap((handle) =>
              handle.stdout.pipe(Stream.decodeText(), Stream.mkString),
            ),
          ),
        ),
      ),
      Effect.mapError(
        (cause) =>
          new MachinePolicyError({
            source: path,
            reason: "the device profile cannot be read",
            cause,
          }),
      ),
    )
    return { source: path, text } satisfies MachinePolicySourceText
  })
}

export function decodeWindowsPolicyQuery(output: string) {
  const line = output
    .split(/\r?\n/u)
    .map((candidate) => candidate.trim())
    .find((candidate) => candidate.startsWith(`${WINDOWS_POLICY_VALUE} `))
  const match = line?.match(/^\S+\s+REG_(?:SZ|EXPAND_SZ|MULTI_SZ)\s+(.*)$/u)
  return match?.[1]?.trim() ?? null
}

export function readMachinePolicyRegistry() {
  return Effect.gen(function* () {
    const source = `${WINDOWS_POLICY_KEY}\\${WINDOWS_POLICY_VALUE}`
    const handle = yield* makeExplicitProcessEnvironment({
      purpose: "reg.exe",
      environment: process.env,
    })
      .pipe(
        Effect.flatMap((environmentProjection) =>
          spawnProjectedCommand(
            makeProjectedCommand(
              "reg.exe",
              ["query", WINDOWS_POLICY_KEY, "/v", WINDOWS_POLICY_VALUE],
              {
                environmentProjection,
                stdin: "ignore",
                stdout: "pipe",
                stderr: "pipe",
              },
            ),
          ),
        ),
      )
      .pipe(
        Effect.mapError(
          (cause) =>
            new MachinePolicyError({
              source,
              reason: "the registry could not be read",
              cause,
            }),
        ),
      )
    const output = yield* handle.stdout.pipe(
      Stream.decodeText(),
      Stream.mkString,
      Effect.mapError(
        (cause) =>
          new MachinePolicyError({
            source,
            reason: "the registry could not be read",
            cause,
          }),
      ),
    )
    const exitCode = yield* handle.exitCode.pipe(
      Effect.mapError(
        (cause) =>
          new MachinePolicyError({
            source,
            reason: "the registry could not be read",
            cause,
          }),
      ),
    )
    const text = exitCode === 0 ? decodeWindowsPolicyQuery(output) : null
    return text === null
      ? null
      : ({ source, text } satisfies MachinePolicySourceText)
  }).pipe(Effect.scoped)
}

export function readMachinePolicySources(input: {
  readonly platform: string
  readonly devOverridePath: string | undefined
}) {
  return Effect.gen(function* () {
    if (input.devOverridePath !== undefined) {
      const override = yield* readMachinePolicyFile(input.devOverridePath)
      if (override === null)
        return yield* new MachinePolicyError({
          source: input.devOverridePath,
          reason: "no file is there",
        })
      return [override]
    }
    const file = yield* readMachinePolicyFile(
      machinePolicyFilePath(input.platform),
    )
    const profile =
      input.platform === "darwin"
        ? yield* readMachinePolicyProfile(MACOS_MANAGED_PREFERENCES_PATH)
        : input.platform === "win32"
          ? yield* readMachinePolicyRegistry()
          : null
    return [profile, file].filter((source) => source !== null)
  })
}

export function loadMachinePolicy(input: {
  readonly sources: ReadonlyArray<MachinePolicySourceText>
}) {
  return Effect.gen(function* () {
    const [only, second] = input.sources
    if (only === undefined) return null
    if (second !== undefined)
      return yield* new MachinePolicyError({
        source: only.source,
        reason: `a machine policy is also installed at ${second.source}, and only one may be`,
      })
    const document = yield* decodeMachinePolicyText(only)
    return {
      source: only.source,
      document,
      fingerprint: yield* managedPolicyFingerprint(document),
    } satisfies MachinePolicy
  })
}
