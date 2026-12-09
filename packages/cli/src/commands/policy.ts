import { decodeData, loadSession, type SessionOptions } from "#cli/session"
import { cliError, writeJson, writeOut } from "#cli/output"
import {
  type ManagedPolicyDocument,
  ManagedPolicyStateSchema,
  organizationPolicyProblems,
} from "@outer/gate/contracts/managed-policy"
import {
  debianPolicyPackage,
  macosProfile,
  windowsAdml,
  windowsAdmx,
} from "@outer/gate/managed-policy-templates"
import {
  decodeMachinePolicyText,
  loadMachinePolicy,
  managedPolicyFingerprint,
  readMachinePolicyFile,
  readMachinePolicySources,
} from "@outer/gate/managed-policy-file"
import { Context, Effect, FileSystem, Path } from "effect"
import * as Crypto from "@outer/utils/crypto"

export const PolicyDevOverride = Context.Reference<string | undefined>(
  "@outer/cli/PolicyDevOverride",
  { defaultValue: () => undefined },
)

const SAMPLE_POLICY: ManagedPolicyDocument = {
  schemaVersion: 1,
  organization: {
    name: "Example Corp",
    supportUrl: "https://it.example.com/outer",
  },
  limits: {
    permissions: { maxChoice: "approve_for_me" },
    telemetry: false,
  },
}

export function policyTemplates(input: {
  readonly json: boolean
  readonly directory: string
  readonly policy: string | undefined
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const crypto = yield* Crypto.Crypto
    const found =
      input.policy === undefined
        ? null
        : yield* readMachinePolicyFile(input.policy).pipe(
            Effect.mapError((cause) => cliError("failed", cause.message)),
          )
    if (input.policy !== undefined && found === null)
      return yield* cliError("invalid_arguments", `No file at ${input.policy}.`)
    const document =
      found === null
        ? SAMPLE_POLICY
        : yield* decodeMachinePolicyText(found).pipe(
            Effect.mapError((cause) => cliError("refused", cause.message)),
          )
    const uuid = crypto.randomUUIDv4.pipe(
      Effect.mapError(() =>
        cliError("failed", "The profile's identifiers could not be made."),
      ),
    )
    const profile = macosProfile(document, {
      profile: (yield* uuid).toUpperCase(),
      payload: (yield* uuid).toUpperCase(),
    })
    if (profile.kind === "invalid")
      return yield* cliError("refused", profile.reason)
    const debian = debianPolicyPackage(document)
    const files = [
      [path.join("macos", "outer.mobileconfig"), profile.profile],
      [path.join("windows", "outer.admx"), windowsAdmx()],
      [path.join("windows", "en-US", "outer.adml"), windowsAdml()],
      [path.join("linux", "outer-policy", "DEBIAN", "control"), debian.control],
      [
        path.join("linux", "outer-policy", "DEBIAN", "conffiles"),
        debian.conffiles,
      ],
      [
        path.join("linux", "outer-policy", "etc", "outer", "policy.json"),
        debian.policy,
      ],
    ] as const
    const written: Array<string> = []
    for (const [relative, contents] of files) {
      const file = path.join(input.directory, relative)
      yield* fileSystem
        .makeDirectory(path.dirname(file), { recursive: true })
        .pipe(
          Effect.andThen(fileSystem.writeFileString(file, contents)),
          Effect.mapError(() =>
            cliError("failed", `${file} could not be written.`),
          ),
        )
      written.push(file)
    }
    if (input.json) return yield* writeJson({ files: written })
    return yield* Effect.forEach(written, (file) => writeOut(file), {
      discard: true,
    })
  })
}

export function policyCheck(input: {
  readonly json: boolean
  readonly file: string
  readonly organization: boolean
}) {
  return Effect.gen(function* () {
    const found = yield* readMachinePolicyFile(input.file).pipe(
      Effect.mapError((cause) => cliError("failed", cause.message)),
    )
    if (found === null)
      return yield* cliError("invalid_arguments", `No file at ${input.file}.`)
    const document = yield* decodeMachinePolicyText(found).pipe(
      Effect.mapError((cause) => cliError("refused", cause.message)),
    )
    const problems = input.organization
      ? organizationPolicyProblems(document)
      : []
    if (problems.length > 0)
      return yield* cliError("refused", problems.join(" "))
    const fingerprint = yield* managedPolicyFingerprint(document).pipe(
      Effect.mapError(() =>
        cliError("failed", "The policy's fingerprint could not be made."),
      ),
    )
    const organization = document.organization.name
    if (input.json)
      return yield* writeJson({ valid: true, organization, fingerprint })
    yield* writeOut(`Valid policy for ${organization}.`)
    return yield* writeOut(`Fingerprint: ${fingerprint}`)
  })
}

export function policyShow(common: {
  readonly session: SessionOptions
  readonly json: boolean
  readonly environment: Readonly<Record<string, string | undefined>>
}) {
  return Effect.gen(function* () {
    const sources = yield* readMachinePolicySources({
      platform: process.platform,
      devOverridePath: yield* PolicyDevOverride,
    }).pipe(Effect.mapError((cause) => cliError("refused", cause.message)))
    const installed = yield* loadMachinePolicy({ sources }).pipe(
      Effect.mapError((cause) =>
        cliError(
          "refused",
          "message" in cause
            ? cause.message
            : "The policy's fingerprint could not be made.",
        ),
      ),
    )
    const active = yield* loadSession({
      options: common.session,
      environment: common.environment,
    })
    const state = yield* decodeData(
      ManagedPolicyStateSchema,
      yield* active.call("gateway.internal.managedPolicy.get"),
    )
    const loaded =
      installed === null
        ? state.machine === null
        : state.machine?.fingerprint === installed.fingerprint
    if (common.json) {
      yield* writeJson({
        installed:
          installed === null
            ? null
            : {
                source: installed.source,
                organization: installed.document.organization.name,
                fingerprint: installed.fingerprint,
              },
        running: {
          machine: state.machine,
          loadedInstalled: loaded,
          collectives: state.collectives,
        },
      })
      return
    }
    yield* writeOut(
      installed === null
        ? state.machine === null
          ? "No machine policy is installed on this computer, and the running Gateway enforces none."
          : `No machine policy is installed now, and the running Gateway still enforces the one from ${state.machine.source}; restart Outer.`
        : `Machine policy for ${installed.document.organization.name} at ${installed.source}. ${
            loaded
              ? "The running Gateway loaded it."
              : "The running Gateway has not loaded it; restart Outer."
          }`,
    )
    for (const collective of state.collectives)
      yield* writeOut(
        collective.blocked === null
          ? `Organization policy of ${collective.organization ?? collective.collective}: in force.`
          : `Organization policy of ${collective.organization ?? collective.collective}: ${collective.blocked}`,
      )
  })
}
