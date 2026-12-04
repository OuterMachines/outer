import {
  GatewayContentAddressSchema,
  GatewayNonEmptyStringSchema,
} from "@outer/gate/contracts/common"
import {
  VM_SETUP_HARNESS_RECORD_MARKER,
  VmSetupArtifactReferenceSchema,
  VmSetupFailedSectionSchema,
  VmSetupHarnessInstallSchema,
  VmSetupPhaseSchema,
  VmSetupSectionIdSchema,
  VmSetupSectionSourceSchema,
  vmSetupArtifactVariablePrefix,
  vmSetupScriptIssue,
  vmSetupSectionLabel,
  type PluginVmSetupManifest,
  type VmSetupFailedSection,
  type VmSetupHarnessInstall,
  type VmSetupPhase,
  type VmSetupSectionSource,
} from "@outer/gate/contracts/vm-setup"
import {
  canonicalJson,
  compareCanonicalText,
} from "@outer/utils/canonical-json"
import { Data, Effect, Option, Result, Schema } from "effect"
import type { PlaceExecEgress } from "#services/place/host-broker"

export const VM_SETUP_PLAN_SCHEMA_VERSION = "outer.vm-setup-plan.v1"
export const VM_SETUP_SPACE_SECTION_ID = "space"

export const VmSetupArtifactIdentitySchema = Schema.Struct({
  ...VmSetupArtifactReferenceSchema.fields,
  recipe: Schema.Literals([
    "npm-package",
    "vendor-release-channel",
    "https-archive",
  ]),
  version: GatewayNonEmptyStringSchema,
  url: Schema.String.check(
    Schema.isMaxLength(2048),
    Schema.isPattern(/^https:\/\/[^\s'"\\]+$/u),
  ),
  sha256: GatewayContentAddressSchema,
  integrity: Schema.NullOr(
    Schema.String.check(
      Schema.isMaxLength(256),
      Schema.isPattern(/^sha512-[A-Za-z0-9+/=]+$/u),
    ),
  ),
  bytes: Schema.NullOr(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))),
})
export type VmSetupArtifactIdentity = Schema.Schema.Type<
  typeof VmSetupArtifactIdentitySchema
>

export const VmSetupPlanSectionSchema = Schema.Struct({
  phase: VmSetupPhaseSchema,
  source: VmSetupSectionSourceSchema,
  sectionId: VmSetupSectionIdSchema,
  script: Schema.String,
  artifacts: Schema.Array(VmSetupArtifactIdentitySchema),
  digest: GatewayContentAddressSchema,
})
export type VmSetupPlanSection = Schema.Schema.Type<
  typeof VmSetupPlanSectionSchema
>

export const VmSetupPlanSchema = Schema.Struct({
  schemaVersion: Schema.Literal(VM_SETUP_PLAN_SCHEMA_VERSION),
  spaceId: GatewayNonEmptyStringSchema,
  setupSections: Schema.Array(VmSetupPlanSectionSchema),
  bootSections: Schema.Array(VmSetupPlanSectionSchema),
  assembledDigest: GatewayContentAddressSchema,
  bootDigest: GatewayContentAddressSchema,
  planDigest: GatewayContentAddressSchema,
})
export type VmSetupPlan = Schema.Schema.Type<typeof VmSetupPlanSchema>

export type VmSetupPluginSectionInput = {
  readonly pluginId: string
  readonly sectionId: string
  readonly script: string
  readonly artifacts: ReadonlyArray<VmSetupArtifactIdentity>
}

export type VmSetupPluginBootSectionInput = {
  readonly pluginId: string
  readonly sectionId: string
  readonly script: string
}

export class VmSetupPlanError extends Data.TaggedError("VmSetupPlanError")<{
  readonly message: string
}> {}

const planError = (message: string) => new VmSetupPlanError({ message })

const digestText = (text: string) =>
  Crypto.Crypto.use((crypto) =>
    crypto.digest("SHA-256", new TextEncoder().encode(text)),
  ).pipe(
    Effect.map((bytes) => `sha256:${Hex.encode(bytes)}` as const),
    Effect.mapError(() => planError("VM setup digest could not be computed.")),
  )

const sectionDigestInput = (section: {
  readonly phase: VmSetupPhase
  readonly source: VmSetupSectionSource
  readonly sectionId: string
  readonly script: string
  readonly artifacts: ReadonlyArray<VmSetupArtifactIdentity>
}) =>
  canonicalJson({
    schemaVersion: "outer.vm-setup-section.v1",
    phase: section.phase,
    source: section.source,
    sectionId: section.sectionId,
    script: section.script,
    artifacts: section.artifacts.map((artifact) => ({ ...artifact })),
  })

export const vmSetupSectionDigest = (section: {
  readonly phase: VmSetupPhase
  readonly source: VmSetupSectionSource
  readonly sectionId: string
  readonly script: string
  readonly artifacts: ReadonlyArray<VmSetupArtifactIdentity>
}) => digestText(sectionDigestInput(section))

const sectionRefs = (sections: ReadonlyArray<VmSetupPlanSection>) =>
  sections.map((section) => ({
    phase: section.phase,
    source: section.source,
    sectionId: section.sectionId,
    digest: section.digest,
  }))

const planDigests = (input: {
  readonly spaceId: string
  readonly setupSections: ReadonlyArray<VmSetupPlanSection>
  readonly bootSections: ReadonlyArray<VmSetupPlanSection>
}) =>
  Effect.gen(function* () {
    const assembledDigest = yield* digestText(
      canonicalJson({
        schemaVersion: "outer.vm-setup-assembly.v1",
        sections: sectionRefs(input.setupSections),
      }),
    )
    const bootDigest = yield* digestText(
      canonicalJson({
        schemaVersion: "outer.vm-setup-boot.v1",
        sections: sectionRefs(input.bootSections),
      }),
    )
    const planDigest = yield* digestText(
      canonicalJson({
        schemaVersion: VM_SETUP_PLAN_SCHEMA_VERSION,
        spaceId: input.spaceId,
        assembledDigest,
        bootDigest,
      }),
    )
    return { assembledDigest, bootDigest, planDigest }
  })

const compareInPluginOrder = (
  sections: ReadonlyArray<{ readonly pluginId: string }>,
) => {
  const ranks = new Map<string, number>()
  for (const { pluginId } of sections)
    if (!ranks.has(pluginId)) ranks.set(pluginId, ranks.size)
  const rank = (source: VmSetupSectionSource) =>
    source.kind === "plugin"
      ? (ranks.get(source.pluginId) ?? ranks.size)
      : ranks.size
  return (
    left: { readonly source: VmSetupSectionSource; readonly sectionId: string },
    right: {
      readonly source: VmSetupSectionSource
      readonly sectionId: string
    },
  ) =>
    rank(left.source) - rank(right.source) ||
    compareCanonicalText(left.sectionId, right.sectionId)
}

const validateSectionInput = (input: {
  readonly phase: VmSetupPhase
  readonly source: VmSetupSectionSource
  readonly sectionId: string
  readonly script: string
  readonly artifacts: ReadonlyArray<VmSetupArtifactIdentity>
}) =>
  Effect.gen(function* () {
    const label = vmSetupSectionLabel(input)
    if (!Schema.is(VmSetupSectionIdSchema)(input.sectionId))
      return yield* Effect.fail(
        planError(`VM ${input.phase} section ${label} has an invalid id.`),
      )
    const issue = vmSetupScriptIssue(input.script)
    if (issue !== undefined)
      return yield* Effect.fail(
        planError(`VM ${input.phase} section ${label}: ${issue}`),
      )
    const artifacts = yield* Effect.forEach(input.artifacts, (artifact) =>
      Schema.decodeUnknownEffect(VmSetupArtifactIdentitySchema, {
        onExcessProperty: "error",
      })(artifact).pipe(
        Effect.mapError(() =>
          planError(
            `VM ${input.phase} section ${label} carries a malformed artifact identity.`,
          ),
        ),
      ),
    )
    if (
      new Set(artifacts.map((artifact) => artifact.packId)).size !==
      artifacts.length
    )
      return yield* Effect.fail(
        planError(
          `VM ${input.phase} section ${label} lists one runtime pack more than once.`,
        ),
      )
    if (
      new Set(
        artifacts.map((artifact) =>
          vmSetupArtifactVariablePrefix(artifact.packId),
        ),
      ).size !== artifacts.length
    )
      return yield* Effect.fail(
        planError(
          `VM ${input.phase} section ${label} lists runtime packs whose environment variable names collide.`,
        ),
      )
    return artifacts
  })

export const assembleVmSetupPlan = (input: {
  readonly spaceId: string
  readonly pluginSections: ReadonlyArray<VmSetupPluginSectionInput>
  readonly pluginBootSections: ReadonlyArray<VmSetupPluginBootSectionInput>
  readonly spaceScript: string | null
}) =>
  Effect.gen(function* () {
    const perPlugin = new Map<string, Set<string>>()
    const claim = (phase: VmSetupPhase, pluginId: string, sectionId: string) =>
      Effect.gen(function* () {
        const key = `${phase}:${pluginId}`
        const claimed = perPlugin.get(key) ?? new Set<string>()
        if (claimed.has(sectionId))
          yield* Effect.fail(
            planError(
              `Plugin ${pluginId} contributes VM ${phase} section ${sectionId} more than once.`,
            ),
          )
        perPlugin.set(key, claimed.add(sectionId))
      })
    const setupSections: Array<VmSetupPlanSection> = []
    for (const section of input.pluginSections) {
      yield* claim("setup", section.pluginId, section.sectionId)
      const source = { kind: "plugin" as const, pluginId: section.pluginId }
      const artifacts = yield* validateSectionInput({
        phase: "setup",
        source,
        sectionId: section.sectionId,
        script: section.script,
        artifacts: section.artifacts,
      })
      const planned = {
        phase: "setup" as const,
        source,
        sectionId: section.sectionId,
        script: section.script,
        artifacts,
      }
      setupSections.push({
        ...planned,
        digest: yield* vmSetupSectionDigest(planned),
      })
    }
    setupSections.sort(compareInPluginOrder(input.pluginSections))
    if (input.spaceScript !== null && input.spaceScript.trim() !== "") {
      const planned = {
        phase: "setup" as const,
        source: { kind: "space" as const },
        sectionId: VM_SETUP_SPACE_SECTION_ID,
        script: input.spaceScript,
        artifacts: [],
      }
      yield* validateSectionInput(planned)
      setupSections.push({
        ...planned,
        digest: yield* vmSetupSectionDigest(planned),
      })
    }
    const bootSections: Array<VmSetupPlanSection> = []
    for (const section of input.pluginBootSections) {
      yield* claim("boot", section.pluginId, section.sectionId)
      const planned = {
        phase: "boot" as const,
        source: { kind: "plugin" as const, pluginId: section.pluginId },
        sectionId: section.sectionId,
        script: section.script,
        artifacts: [],
      }
      yield* validateSectionInput(planned)
      bootSections.push({
        ...planned,
        digest: yield* vmSetupSectionDigest(planned),
      })
    }
    bootSections.sort(compareInPluginOrder(input.pluginBootSections))
    const digests = yield* planDigests({
      spaceId: input.spaceId,
      setupSections,
      bootSections,
    })
    return yield* Schema.decodeUnknownEffect(VmSetupPlanSchema, {
      onExcessProperty: "error",
    })({
      schemaVersion: VM_SETUP_PLAN_SCHEMA_VERSION,
      spaceId: input.spaceId,
      setupSections,
      bootSections,
      ...digests,
    }).pipe(
      Effect.mapError(() => planError("VM setup plan violated its schema.")),
    )
  })

export const verifyVmSetupPlan = (plan: unknown) =>
  Effect.gen(function* () {
    const decoded = yield* Schema.decodeUnknownEffect(VmSetupPlanSchema, {
      onExcessProperty: "error",
    })(plan).pipe(
      Effect.mapError(() => planError("VM setup plan violated its schema.")),
    )
    const rebuilt = yield* assembleVmSetupPlan({
      spaceId: decoded.spaceId,
      pluginSections: decoded.setupSections.flatMap((section) =>
        section.source.kind === "plugin"
          ? [
              {
                pluginId: section.source.pluginId,
                sectionId: section.sectionId,
                script: section.script,
                artifacts: section.artifacts,
              },
            ]
          : [],
      ),
      pluginBootSections: decoded.bootSections.flatMap((section) =>
        section.source.kind === "plugin"
          ? [
              {
                pluginId: section.source.pluginId,
                sectionId: section.sectionId,
                script: section.script,
              },
            ]
          : [],
      ),
      spaceScript:
        decoded.setupSections.find((section) => section.source.kind === "space")
          ?.script ?? null,
    })
    if (
      decoded.bootSections.some((section) => section.source.kind === "space") ||
      canonicalJson(rebuilt) !== canonicalJson(decoded)
    )
      return yield* Effect.fail(
        planError("VM setup plan digests do not match its sections."),
      )
    return decoded
  })

const shellQuote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`

const artifactVariablePrefix = vmSetupArtifactVariablePrefix

const VM_SETUP_HARNESS_RECORD_FUNCTION = [
  "outer_vm_setup_record_harness() {",
  '  if [ "$#" -ne 3 ]; then',
  '    echo "outer_vm_setup_record_harness: expected a pack id, an entrypoint and an installed path" >&2',
  "    return 64",
  "  fi",
  "  local variable version digest",
  `  variable="OUTER_ARTIFACT_$(printf '%s' "$1" | tr '[:lower:]' '[:upper:]' | tr -c 'A-Z0-9' '_')_VERSION"`,
  '  version="${!variable:-}"',
  '  if [ -z "$version" ]; then',
  '    echo "outer_vm_setup_record_harness: runtime pack $1 is not an artifact of this section" >&2',
  "    return 65",
  "  fi",
  '  if [ ! -f "$3" ] || [ -L "$3" ]; then',
  '    echo "outer_vm_setup_record_harness: $3 is not an installed regular file" >&2',
  "    return 66",
  "  fi",
  `  digest="$(sha256sum -- "$3" | cut -d ' ' -f 1)"`,
  `  printf '\\n%s %s %s %s sha256:%s %s\\n' ${shellQuote(VM_SETUP_HARNESS_RECORD_MARKER)} "$1" "$2" "$version" "$digest" "$3"`,
  "}",
]

export const VM_SETUP_FETCH_TIMEOUT_SECONDS = 300

const VM_SETUP_FETCH_FUNCTION = [
  "outer_vm_setup_fetch() {",
  '  if [ "$#" -lt 2 ] || [ "$#" -gt 3 ]; then',
  '    echo "outer_vm_setup_fetch: expected an https URL, an output path, and optionally a SHA-256" >&2',
  "    return 64",
  "  fi",
  '  case "$1" in',
  "    https://*) ;;",
  '    *) echo "outer_vm_setup_fetch: only https URLs are fetched, not $1" >&2; return 64 ;;',
  "  esac",
  '  local url="$1" output="$2" expected="${3:-}" proxy=""',
  '  if [ -n "$expected" ]; then',
  '    if [[ ! "$expected" =~ ^[a-f0-9]{64}$ ]]; then echo "outer_vm_setup_fetch: invalid SHA-256" >&2; return 64; fi',
  '    if [ -n "${OUTER_VM_SETUP_PACKAGE_CACHE_PROXY:-}" ]; then',
  "      local encoded",
  "      encoded=\"$(printf '%s' \"$url\" | base64 | tr -d '\\n=' | tr '/+' '_-')\"",
  '      url="https://vm-packages.outer.internal/v1/$expected?url=$encoded"',
  '      proxy="$OUTER_VM_SETUP_PACKAGE_CACHE_PROXY"',
  "    fi",
  "  fi",
  "  if command -v curl >/dev/null 2>&1; then",
  '    curl --fail --silent --show-error --location --proto "=https" --retry 3 ${proxy:+--proxy "$proxy"} --output "$output" -- "$url" || return "$?"',
  "  elif [ -x /usr/lib/apt/apt-helper ]; then",
  `    local options=(-o APT::Sandbox::User=root -o Acquire::Retries=3 -o Acquire::https::Timeout=${String(VM_SETUP_FETCH_TIMEOUT_SECONDS)})`,
  '    proxy="${proxy:-${https_proxy:-}}"',
  '    if [ -n "$proxy" ]; then options+=(-o "Acquire::https::Proxy=$proxy"); fi',
  '    if [ -n "${SSL_CERT_FILE:-}" ]; then options+=(-o "Acquire::https::CaInfo=$SSL_CERT_FILE"); fi',
  '    /usr/lib/apt/apt-helper "${options[@]}" download-file "$url" "$output" >/dev/null || return "$?"',
  "  else",
  '    echo "outer_vm_setup_fetch: this VM has neither curl nor apt to download $1" >&2',
  "    return 69",
  "  fi",
  '  if [ -n "$expected" ]; then',
  "    local actual",
  '    actual="$(sha256sum -- "$output" | cut -d " " -f 1)" || return "$?"',
  '    if [ "$actual" != "$expected" ]; then',
  '      rm -f -- "$output"',
  '      echo "outer_vm_setup_fetch: checksum mismatch: the downloaded package has sha256 $actual, setup pins $expected." >&2',
  "      return 65",
  "    fi",
  "  fi",
  "}",
]

export const VM_SETUP_DIRECT_FETCH_MARKER = "outer-vm-setup-direct-fetch.v1"

export const VM_SETUP_DIRECT_FETCH_TRIES = 6

const VM_SETUP_DIRECT_FETCH_FUNCTION = [
  "outer_vm_setup_fetch() {",
  '  if [ "$#" -lt 2 ] || [ "$#" -gt 3 ]; then',
  '    echo "outer_vm_setup_fetch: expected an https URL, an output path, and optionally a SHA-256" >&2',
  "    return 64",
  "  fi",
  '  case "$1" in',
  "    https://*) ;;",
  '    *) echo "outer_vm_setup_fetch: only https URLs are fetched, not $1" >&2; return 64 ;;',
  "  esac",
  '  local url="$1" output="$2" expected="${3:-}" host attempt=0 code status',
  '  if [ -n "$expected" ] && [[ ! "$expected" =~ ^[a-f0-9]{64}$ ]]; then echo "outer_vm_setup_fetch: invalid SHA-256" >&2; return 64; fi',
  '  host="${url#https://}"; host="${host%%/*}"; host="${host##*@}"; host="${host%%:*}"',
  "  if ! command -v curl >/dev/null 2>&1; then",
  '    echo "outer_vm_setup_fetch: this VM has no curl to download $1" >&2',
  "    return 69",
  "  fi",
  '  rm -f -- "$output"',
  "  while :; do",
  "    attempt=$((attempt + 1))",
  "    code=0",
  `    status="$(curl --fail --silent --show-error --location --proto "=https" --connect-timeout 30 --speed-limit 1024 --speed-time 60 --max-time ${String(VM_SETUP_FETCH_TIMEOUT_SECONDS)} --continue-at - --write-out '%{http_code}' --output "$output" -- "$url")" || code=$?`,
  '    [ "$code" -eq 0 ] && break',
  '    if [ "$code" -eq 33 ] || [ "$code" -eq 36 ]; then rm -f -- "$output"; fi',
  `    case "$status" in 408|429) ;; 4??) attempt=${String(VM_SETUP_DIRECT_FETCH_TRIES)} ;; esac`,
  `    if [ "$attempt" -ge ${String(VM_SETUP_DIRECT_FETCH_TRIES)} ]; then`,
  `      printf '\\n%s GET %s failed %s\\n' ${shellQuote(VM_SETUP_DIRECT_FETCH_MARKER)} "$host" "\${status:-000}"`,
  '      return "$code"',
  "    fi",
  '    echo "outer_vm_setup_fetch: $host answered ${status:-nothing} (curl exit $code); trying again" >&2',
  "    sleep $((attempt * 2))",
  "  done",
  `  printf '\\n%s GET %s fetched %s\\n' ${shellQuote(VM_SETUP_DIRECT_FETCH_MARKER)} "$host" "\${status:-000}"`,
  '  if [ -n "$expected" ]; then',
  "    local actual",
  '    actual="$(sha256sum -- "$output" | cut -d " " -f 1)" || return "$?"',
  '    if [ "$actual" != "$expected" ]; then',
  '      rm -f -- "$output"',
  '      echo "outer_vm_setup_fetch: checksum mismatch: the downloaded package has sha256 $actual, setup pins $expected." >&2',
  "      return 65",
  "    fi",
  "  fi",
  "}",
]

const DirectFetchStatusSchema = Schema.NumberFromString.check(Schema.isInt())

export const vmSetupDirectFetchReceipts = (
  output: string,
): ReadonlyArray<VmSetupEgressReceipt> =>
  output.split("\n").flatMap((line) => {
    const fields = line.trim().split(" ")
    if (fields.length !== 5 || fields[0] !== VM_SETUP_DIRECT_FETCH_MARKER)
      return []
    const [, method, host, outcome, status] = fields
    if (
      method === undefined ||
      host === undefined ||
      host === "" ||
      outcome === undefined ||
      outcome === ""
    )
      return []
    const httpStatus = Schema.decodeUnknownOption(DirectFetchStatusSchema)(
      status,
    )
    return [
      {
        method,
        host,
        outcome,
        httpStatus:
          Option.isSome(httpStatus) && httpStatus.value > 0
            ? httpStatus.value
            : null,
      },
    ]
  })

export const vmSetupPackageCacheProxy = (
  egress: Pick<PlaceExecEgress, "packageCache" | "environment"> | undefined,
) =>
  egress?.packageCache === true
    ? egress.environment.find(({ name }) => name === "https_proxy")?.value
    : undefined

export const renderVmSetupSection = (
  section: VmSetupPlanSection,
  options?: {
    readonly packageCacheProxy?: string
    readonly direct?: boolean
  },
) => {
  const lines = [
    "set -euo pipefail",
    `export OUTER_VM_SETUP_PHASE=${shellQuote(section.phase)}`,
    `export OUTER_VM_SETUP_SECTION=${shellQuote(vmSetupSectionLabel(section))}`,
    `export OUTER_VM_SETUP_SECTION_DIGEST=${shellQuote(section.digest)}`,
    `export OUTER_VM_SETUP_PACKAGE_CACHE_PROXY=${shellQuote(options?.packageCacheProxy ?? "")}`,
  ]
  if (section.phase === "setup")
    lines.push(
      `export OUTER_VM_SETUP_ARTIFACTS_JSON=${shellQuote(
        canonicalJson(
          section.artifacts.map((artifact) => ({
            ...artifact,
            sha256Hex: artifact.sha256.slice("sha256:".length),
          })),
        ),
      )}`,
      ...VM_SETUP_HARNESS_RECORD_FUNCTION,
      ...(options?.direct === true
        ? VM_SETUP_DIRECT_FETCH_FUNCTION
        : VM_SETUP_FETCH_FUNCTION),
    )
  for (const artifact of section.artifacts) {
    const prefix = artifactVariablePrefix(artifact.packId)
    lines.push(
      `export ${prefix}_VERSION=${shellQuote(artifact.version)}`,
      `export ${prefix}_URL=${shellQuote(artifact.url)}`,
      `export ${prefix}_SHA256=${shellQuote(artifact.sha256.slice("sha256:".length))}`,
      `export ${prefix}_ENTRYPOINT=${shellQuote(artifact.entrypoint)}`,
    )
    if (artifact.integrity !== null)
      lines.push(`export ${prefix}_INTEGRITY=${shellQuote(artifact.integrity)}`)
    if (artifact.bytes !== null)
      lines.push(`export ${prefix}_BYTES=${String(artifact.bytes)}`)
  }
  return `${lines.join("\n")}\n\n${section.script}${section.script.endsWith("\n") ? "" : "\n"}`
}

export const VmSetupOutcomeLogSchema = Schema.Struct({
  log: Schema.String,
  logTruncated: Schema.Boolean,
})

export const VmSetupEgressReceiptSchema = Schema.Struct({
  method: Schema.NullOr(Schema.String),
  host: Schema.NullOr(Schema.String),
  outcome: GatewayNonEmptyStringSchema,
  httpStatus: Schema.NullOr(Schema.Int),
})
export type VmSetupEgressReceipt = Schema.Schema.Type<
  typeof VmSetupEgressReceiptSchema
>

export const VmSetupOutcomeSchema = Schema.Union([
  Schema.Struct({
    _tag: Schema.Literal("building"),
    planDigest: GatewayContentAddressSchema,
    snapshotRef: Schema.NullOr(Schema.String),
  }),
  Schema.Struct({
    _tag: Schema.Literal("ready"),
    planDigest: GatewayContentAddressSchema,
    snapshotRef: Schema.NullOr(Schema.String),
    reused: Schema.Boolean,
    builtAtEpochMs: Schema.Int,
    ...VmSetupOutcomeLogSchema.fields,
  }),
  Schema.Struct({
    _tag: Schema.Literals(["failed", "boot_failed"]),
    planDigest: GatewayContentAddressSchema,
    section: VmSetupFailedSectionSchema,
    ...VmSetupOutcomeLogSchema.fields,
  }),
  Schema.Struct({
    _tag: Schema.Literal("aborted"),
    planDigest: GatewayContentAddressSchema,
    message: Schema.String,
    log: Schema.optional(Schema.String),
    logTruncated: Schema.optional(Schema.Boolean),
  }),
  Schema.Struct({
    _tag: Schema.Literal("unavailable"),
    planDigest: GatewayContentAddressSchema,
    message: Schema.String,
  }),
])
export type VmSetupOutcome = Schema.Schema.Type<typeof VmSetupOutcomeSchema>

const VM_SETUP_OUTPUT_TAIL_CHARACTERS = 1_024

export const vmSetupOutputTail = (log: string) => {
  const text = log.trimEnd()
  if (text.length === 0) return ""
  const start = text.length - VM_SETUP_OUTPUT_TAIL_CHARACTERS
  const tail =
    start <= 0 ? text : text.slice(text.indexOf("\n", start) + 1 || start)
  return ` Its output ended with:\n${tail}`
}

export const vmSetupFailedSection = (
  section: VmSetupPlanSection,
  outcome: { readonly exitCode: number | null; readonly timedOut: boolean },
): VmSetupFailedSection => ({
  phase: section.phase,
  source: section.source,
  sectionId: section.sectionId,
  digest: section.digest,
  exitCode: outcome.exitCode,
  timedOut: outcome.timedOut,
})

const SECRET_ENVIRONMENT_NAME =
  /(?:TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|API_?KEY)/iu

export const vmSetupSecretValues = (
  environment: ReadonlyArray<{ readonly name: string; readonly value: string }>,
) => {
  const secrets = new Set<string>()
  for (const entry of environment) {
    if (entry.value.length < 4) continue
    if (SECRET_ENVIRONMENT_NAME.test(entry.name)) secrets.add(entry.value)
    if (!URL.canParse(entry.value)) continue
    const url = new URL(entry.value)
    if (url.password.length === 0) continue
    const decoded = Result.try(() => decodeURIComponent(url.password))
    const passwords = [
      url.password,
      ...(Result.isSuccess(decoded) && decoded.success.length >= 4
        ? [decoded.success]
        : []),
    ]
    const username = Result.try(() => decodeURIComponent(url.username))
    for (const password of passwords) {
      for (const text of [
        password,
        `${url.username}:${password}`,
        ...(Result.isSuccess(username)
          ? [`${username.success}:${password}`]
          : []),
      ]) {
        secrets.add(text)
        secrets.add(Base64.encode(text))
        secrets.add(Base64Url.encode(text))
      }
    }
  }
  return [...secrets].sort((left, right) => right.length - left.length)
}

export const makeVmSetupLog = (input: {
  readonly maximumBytes: number
  readonly redact: ReadonlyArray<string>
}) => {
  const secrets = input.redact.filter((secret) => secret.length > 0)
  const hold = Math.max(0, ...secrets.map((secret) => secret.length - 1))
  const retainLimit = input.maximumBytes * 2
  let pending = ""
  let chunks: Array<string> = []
  let retained = 0
  let truncated = false
  const redactPrefix = (text: string, final: boolean) => {
    const holdFrom = final ? text.length : Math.max(0, text.length - hold)
    let output = ""
    let index = 0
    for (;;) {
      let matchAt = -1
      let matchLength = 0
      for (const secret of secrets) {
        const at = text.indexOf(secret, index)
        if (
          at >= 0 &&
          (matchAt < 0 ||
            at < matchAt ||
            (at === matchAt && secret.length > matchLength))
        ) {
          matchAt = at
          matchLength = secret.length
        }
      }
      if (matchAt < 0 || matchAt >= holdFrom) break
      output += `${text.slice(index, matchAt)}[redacted]`
      index = matchAt + matchLength
    }
    const safeEnd = Math.max(index, holdFrom)
    output += text.slice(index, safeEnd)
    pending = text.slice(safeEnd)
    return output
  }
  const retain = (text: string) => {
    if (text.length === 0) return
    chunks.push(text)
    retained += text.length
    if (retained > retainLimit) {
      const joined = chunks.join("")
      const kept = joined.slice(joined.length - input.maximumBytes)
      chunks = [kept]
      retained = kept.length
      truncated = true
    }
  }
  const append = (text: string) => {
    retain(redactPrefix(pending + text, false))
  }
  const finish = () => {
    retain(redactPrefix(pending, true))
    const redacted = chunks.join("")
    const bytes = new TextEncoder().encode(redacted)
    if (bytes.byteLength <= input.maximumBytes)
      return { log: redacted, logTruncated: truncated }
    const tail = new TextDecoder("utf-8", { fatal: false }).decode(
      bytes.subarray(bytes.byteLength - input.maximumBytes),
    )
    const newline = tail.indexOf("\n")
    const trimmed =
      newline >= 0 && newline < tail.length - 1 ? tail.slice(newline + 1) : tail
    const safe =
      new TextEncoder().encode(trimmed).byteLength <= input.maximumBytes
        ? trimmed
        : trimmed.slice(Math.ceil(trimmed.length / 2))
    return { log: safe, logTruncated: true }
  }
  return { append, finish }
}

export const vmSetupManifestArtifactIssue = (input: {
  readonly vmSetup: PluginVmSetupManifest | undefined
  readonly provisions: ReadonlyArray<{
    readonly packId: string
    readonly managedTargets: ReadonlyArray<{
      readonly entrypoints: ReadonlyArray<{ readonly name: string }>
    }>
  }>
}) => {
  for (const section of input.vmSetup?.sections ?? []) {
    for (const artifact of section.artifacts ?? []) {
      const provision = input.provisions.find(
        (candidate) => candidate.packId === artifact.packId,
      )
      if (provision === undefined)
        return `VM setup section ${section.sectionId} names runtime pack ${artifact.packId}, which this plugin does not provision.`
      if (
        !provision.managedTargets.some((target) =>
          target.entrypoints.some(
            (entrypoint) => entrypoint.name === artifact.entrypoint,
          ),
        )
      )
        return `VM setup section ${section.sectionId} names entrypoint ${artifact.entrypoint}, which runtime pack ${artifact.packId} does not declare.`
    }
  }
  return undefined
}

const decodeHarnessInstall = Schema.decodeUnknownOption(
  VmSetupHarnessInstallSchema,
  { onExcessProperty: "error" },
)

export const parseVmSetupHarnessRecord = (input: {
  readonly section: VmSetupPlanSection
  readonly line: string
}): Result.Result<VmSetupHarnessInstall, string> | undefined => {
  const trimmed = input.line.endsWith("\r")
    ? input.line.slice(0, -1)
    : input.line
  if (!trimmed.startsWith(`${VM_SETUP_HARNESS_RECORD_MARKER} `))
    return undefined
  const fields = trimmed
    .slice(VM_SETUP_HARNESS_RECORD_MARKER.length + 1)
    .split(" ")
  const section = input.section
  if (section.phase !== "setup" || section.source.kind !== "plugin")
    return Result.fail("only plugin setup sections record installed harnesses.")
  const [packId, entrypoint, version, digest, path] = fields
  if (fields.length !== 5 || path === undefined)
    return Result.fail("the harness record is malformed.")
  const artifact = section.artifacts.find(
    (candidate) =>
      candidate.packId === packId && candidate.entrypoint === entrypoint,
  )
  if (artifact === undefined)
    return Result.fail(
      `runtime pack ${packId}:${entrypoint} is not an artifact of this section.`,
    )
  if (artifact.version !== version)
    return Result.fail(
      `runtime pack ${packId} was recorded at ${version}, not the host-resolved ${artifact.version}.`,
    )
  const install = decodeHarnessInstall({
    pluginId: section.source.pluginId,
    sectionId: section.sectionId,
    packId,
    entrypoint,
    version,
    digest,
    path,
  })
  return Option.isSome(install)
    ? Result.succeed(install.value)
    : Result.fail(
        `runtime pack ${packId} was recorded with a malformed digest or a path outside the versioned harness root.`,
      )
}

const VM_SETUP_HARNESS_RECORD_LINE_MAX_CHARS = 4_096

export const makeVmSetupHarnessRecorder = (section: VmSetupPlanSection) => {
  let pending = ""
  const installs = new Map<string, VmSetupHarnessInstall>()
  const issues: Array<string> = []
  const accept = (line: string) => {
    const parsed = parseVmSetupHarnessRecord({ section, line })
    if (parsed === undefined) return
    if (Result.isFailure(parsed)) {
      issues.push(parsed.failure)
      return
    }
    const key = `${parsed.success.packId}\0${parsed.success.entrypoint}`
    if (installs.has(key)) {
      issues.push(
        `runtime pack ${parsed.success.packId}:${parsed.success.entrypoint} was recorded more than once.`,
      )
      return
    }
    installs.set(key, parsed.success)
  }
  let overlong = false
  const absorb = (fragment: string) => {
    if (overlong || fragment === "") return
    pending += fragment.slice(
      0,
      VM_SETUP_HARNESS_RECORD_LINE_MAX_CHARS + 1 - pending.length,
    )
    if (pending.length <= VM_SETUP_HARNESS_RECORD_LINE_MAX_CHARS) return
    if (pending.startsWith(VM_SETUP_HARNESS_RECORD_MARKER))
      issues.push(
        `a harness record line exceeded ${String(VM_SETUP_HARNESS_RECORD_LINE_MAX_CHARS)} characters.`,
      )
    overlong = true
    pending = ""
  }
  const endLine = () => {
    if (!overlong) accept(pending)
    pending = ""
    overlong = false
  }
  return {
    append: (text: string) => {
      let start = 0
      for (
        let newline = text.indexOf("\n", start);
        newline !== -1;
        newline = text.indexOf("\n", start)
      ) {
        absorb(text.slice(start, newline))
        endLine()
        start = newline + 1
      }
      absorb(text.slice(start))
    },
    finish: () => {
      if (pending !== "" || overlong) endLine()
      return {
        installs: [...installs.values()],
        issues: [...issues],
      }
    },
  }
}

export {
  VM_SETUP_HARNESS_INSTALLS_PATH,
  VM_SETUP_HARNESS_ROOT,
  VmSetupHarnessInstallsDocumentSchema,
  makeVmSetupHarnessInstallsDocumentSchema,
} from "@outer/gate/contracts/vm-setup"
import * as Crypto from "@outer/utils/crypto"
import * as Base64 from "effect/encoding/Base64"
import * as Base64Url from "effect/encoding/Base64Url"
import * as Hex from "effect/encoding/Hex"
