import {
  type AccountSettings,
  AccountSettingsSchema,
} from "@outer/gate/contracts/account-settings"
import {
  CollectiveContextIdSchema,
  COLLECTIVE_MANAGEMENT_SCHEMA_VERSION,
} from "@outer/gate/contracts/collective-context"
import { GatewayNonEmptyStringSchema } from "@outer/gate/contracts/common"
import {
  ContextIdentityRefSchema,
  contextMemberAt,
  type ContextMemberView,
} from "@outer/gate/contracts/context-identity"
import { SIGNED_CONTRACT_BODY } from "@outer/gate/contracts/contract-rule"
import {
  FleetEd25519Verifier,
  FleetFactJsonValueSchema,
} from "@outer/gate/contracts/fleet-fact"
import { SpaceTimestampSchema } from "@outer/gate/contracts/folder-space"
import {
  choiceAboveManagedCap,
  CommandSandboxSchema,
  type ManagedPermissionCap,
  SPACE_PERMISSION_CHOICE_ORDER,
  SpacePermissionChoiceSchema,
  type CommandSandbox,
  type SpacePermissionChoice,
} from "@outer/gate/contracts/space-place-permission"
import {
  type SpaceRules,
  SpaceRulesSchema,
} from "@outer/gate/contracts/space-rules"
import { canonicalJson } from "@outer/utils/canonical-json"
import { Effect, Exit, Predicate, Schema } from "effect"

export const MANAGED_POLICY_SCHEMA_VERSION = 1 as const
export const MANAGED_POLICY_SUMMARY_SCHEMA_VERSION =
  "managed-policy-summary.v1" as const

const Text = GatewayNonEmptyStringSchema

const HttpsUrlSchema = Text.check(
  Schema.makeFilter((value) =>
    /^https:\/\/[^\s/]+/iu.test(value) ? undefined : "An https URL.",
  ),
)

const NameListSchema = Schema.Array(Text).check(Schema.isMinLength(1))

const SettingKeySchema = Schema.String.check(
  Schema.isPattern(
    /^[A-Za-z0-9._/-]+\.json:[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)*$/u,
  ),
)

const EnvironmentVariableNameSchema = Schema.String.check(
  Schema.isPattern(/^[A-Za-z_][A-Za-z0-9_]*$/u),
)

export const ManagedPolicySettingSchema = Schema.Struct({
  value: FleetFactJsonValueSchema,
  locked: Schema.Boolean,
})
export type ManagedPolicySetting = Schema.Schema.Type<
  typeof ManagedPolicySettingSchema
>

export const ManagedHarnessPinSchema = Schema.Struct({
  locked: Schema.Boolean,
  place: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        name: EnvironmentVariableNameSchema,
        value: Schema.String,
      }),
    ),
  ),
})
export type ManagedHarnessPin = Schema.Schema.Type<
  typeof ManagedHarnessPinSchema
>

export const ManagedInboundDelegationSchema = Schema.Literals([
  "auto_accept",
  "member_approval_required",
  "refuse",
])
export type ManagedInboundDelegation = Schema.Schema.Type<
  typeof ManagedInboundDelegationSchema
>

export const ManagedPairComputersSchema = Schema.Literals([
  "any",
  "organization",
  "none",
])
export type ManagedPairComputers = Schema.Schema.Type<
  typeof ManagedPairComputersSchema
>

export const ManagedUpdatesSchema = Schema.Struct({
  mode: Schema.Literals(["auto", "off"]),
  feedUrl: Schema.optionalKey(HttpsUrlSchema),
  channels: Schema.optionalKey(NameListSchema),
})

export const ManagedPolicyLimitsSchema = Schema.Struct({
  permissions: Schema.optionalKey(
    Schema.Struct({
      maxChoice: Schema.optionalKey(SpacePermissionChoiceSchema),
      commandSandbox: Schema.optionalKey(CommandSandboxSchema),
      webAccess: Schema.optionalKey(Schema.Boolean),
      commandNetwork: Schema.optionalKey(Schema.Boolean),
      rememberCommandRules: Schema.optionalKey(Schema.Boolean),
    }),
  ),
  places: Schema.optionalKey(Schema.Struct({ allowed: NameListSchema })),
  harnesses: Schema.optionalKey(
    Schema.Struct({
      allowed: Schema.optionalKey(NameListSchema),
      pins: Schema.optionalKey(Schema.Record(Text, ManagedHarnessPinSchema)),
    }),
  ),
  models: Schema.optionalKey(
    Schema.Struct({
      allowedProviders: Schema.optionalKey(NameListSchema),
      endpoints: Schema.optionalKey(Schema.Record(Text, HttpsUrlSchema)),
      budgets: Schema.optionalKey(
        Schema.Struct({
          dailyUsdPerPerson: Schema.Number.check(Schema.isGreaterThan(0)),
        }),
      ),
    }),
  ),
  plugins: Schema.optionalKey(
    Schema.Struct({
      allowed: Schema.optionalKey(NameListSchema),
      required: Schema.optionalKey(NameListSchema),
      localFolders: Schema.optionalKey(Schema.Boolean),
    }),
  ),
  mcpServers: Schema.optionalKey(
    Schema.Struct({
      stdio: Schema.optionalKey(Schema.Boolean),
      allowedHosts: Schema.optionalKey(NameListSchema),
    }),
  ),
  egress: Schema.optionalKey(
    Schema.Struct({ allowedDestinations: NameListSchema }),
  ),
  network: Schema.optionalKey(
    Schema.Struct({
      webApp: Schema.optionalKey(Schema.Boolean),
      phones: Schema.optionalKey(Schema.Boolean),
      pairComputers: Schema.optionalKey(ManagedPairComputersSchema),
      tailscale: Schema.optionalKey(Schema.Boolean),
      hostedComputers: Schema.optionalKey(Schema.Array(Text)),
    }),
  ),
  sharing: Schema.optionalKey(
    Schema.Struct({
      outsideOrganization: Schema.optionalKey(Schema.Boolean),
      inboundDelegation: Schema.optionalKey(ManagedInboundDelegationSchema),
    }),
  ),
  accounts: Schema.optionalKey(
    Schema.Struct({ selfSignup: Schema.optionalKey(Schema.Boolean) }),
  ),
  updates: Schema.optionalKey(ManagedUpdatesSchema),
  releaseServer: Schema.optionalKey(HttpsUrlSchema),
  telemetry: Schema.optionalKey(Schema.Boolean),
})
export type ManagedPolicyLimits = Schema.Schema.Type<
  typeof ManagedPolicyLimitsSchema
>

export const ManagedPolicyDocumentSchema = Schema.Struct({
  schemaVersion: Schema.Literal(MANAGED_POLICY_SCHEMA_VERSION),
  organization: Schema.Struct({
    name: Text,
    supportUrl: Schema.optionalKey(HttpsUrlSchema),
    collective: Schema.optionalKey(CollectiveContextIdSchema),
  }),
  minimumOuterVersion: Schema.optionalKey(Text),
  settings: Schema.optionalKey(
    Schema.Record(SettingKeySchema, ManagedPolicySettingSchema),
  ),
  limits: Schema.optionalKey(ManagedPolicyLimitsSchema),
})
export type ManagedPolicyDocument = Schema.Schema.Type<
  typeof ManagedPolicyDocumentSchema
>

export const decodeManagedPolicyDocument = Schema.decodeUnknownExit(
  ManagedPolicyDocumentSchema,
  { onExcessProperty: "error" },
)

const MACHINE_ONLY_LIMITS = ["updates", "releaseServer", "telemetry"] as const

const MANAGED_SETTINGS_BASES = {
  "settings.json": {},
  "space.json": { name: "Managed policy check" },
} as const

const fitsAccountSettings = Schema.decodeUnknownExit(AccountSettingsSchema, {
  onExcessProperty: "error",
})
const fitsSpaceRules = Schema.decodeUnknownExit(SpaceRulesSchema, {
  onExcessProperty: "error",
})

const MANAGED_LISTS = {
  "settings.json": new Set<string>(["marketplaces", "pluginFolders"]),
  "space.json": new Set<string>([
    "mcpServers",
    "plugins",
    "folders",
    "intents",
    "declarations",
    "permissions",
  ]),
}

const MANAGED_KEYED_ENTRIES = {
  "settings.json": new Set<string>(["agents"]),
  "space.json": new Set<string>(),
}

const MANAGED_ENTRY_LISTS = {
  "settings.json": new Set<string>(["marketplaces", "pluginFolders"]),
  "space.json": new Set<string>([
    "mcpServers",
    "plugins",
    "folders",
    "intents",
    "declarations",
  ]),
}

const MANAGED_WHOLE_CHOICES = {
  "settings.json": new Set<string>(["defaults"]),
  "space.json": new Set<string>(),
}

const isManagedSettingsFile = (file: string): file is ManagedSettingsFile =>
  file === "settings.json" || file === "space.json"

const namesFieldOfEntry = (
  file: ManagedSettingsFile,
  segments: ReadonlyArray<string>,
) => segments.length > 2 && MANAGED_KEYED_ENTRIES[file].has(segments[0] ?? "")

function managedSettingProblem(key: string, setting: ManagedPolicySetting) {
  const [file = "", path = ""] = key.split(":")
  if (!isManagedSettingsFile(file))
    return `settings names ${key}, and ${file} is not a file a policy manages. To lock a plugin's default, lock the Space entry that overrides it, space.json:plugins.`
  const segments = path.split(".")
  const [head = ""] = segments
  if (segments.length > 1 && MANAGED_LISTS[file].has(head))
    return `settings names ${key}, and ${head} is a list a policy sets whole. Set ${file}:${head}.`
  if (segments.length > 1 && MANAGED_WHOLE_CHOICES[file].has(head))
    return `settings names ${key}, and ${head} is one choice a policy manages whole. Set ${file}:${head}.`
  if (
    !setting.locked &&
    !namesFieldOfEntry(file, segments) &&
    (MANAGED_ENTRY_LISTS[file].has(head) ||
      MANAGED_KEYED_ENTRIES[file].has(head))
  )
    return `settings names ${key} as a default, and a default cannot add an entry to ${head}. Lock it or leave it out.`
  if (namesFieldOfEntry(file, segments)) return undefined
  const applied = withPathValue(
    MANAGED_SETTINGS_BASES[file],
    segments,
    setting.value,
  )
  const fits =
    file === "space.json"
      ? Exit.isSuccess(fitsSpaceRules(applied))
      : Exit.isSuccess(fitsAccountSettings(applied))
  return fits
    ? undefined
    : `settings names ${key} with a value ${file} cannot hold.`
}

export function managedSettingsProblems(
  document: ManagedPolicyDocument,
): ReadonlyArray<string> {
  return Object.entries(document.settings ?? {}).flatMap(([key, setting]) => {
    const problem = managedSettingProblem(key, setting)
    return problem === undefined ? [] : [problem]
  })
}

export function organizationPolicyProblems(
  document: ManagedPolicyDocument,
): ReadonlyArray<string> {
  return [
    ...managedSettingsProblems(document),
    ...MACHINE_ONLY_LIMITS.filter(
      (limit) => document.limits?.[limit] !== undefined,
    ).map(
      (limit) =>
        `limits.${limit} applies to the desktop app, so only a machine policy sets it.`,
    ),
    ...(document.organization.collective === undefined
      ? []
      : [
          "organization.collective names a collective from a machine policy; an organization policy already belongs to its collective.",
        ]),
  ]
}

export type ManagedPolicyLayer = "machine" | "organization"

export type ManagedPolicySource = {
  readonly layer: ManagedPolicyLayer
  readonly document: ManagedPolicyDocument
}

export type EffectiveManagedSetting = ManagedPolicySetting & {
  readonly layer: ManagedPolicyLayer
  readonly organization: string
}

export type EffectiveManagedLimits = {
  readonly maxChoice: SpacePermissionChoice | undefined
  readonly commandSandbox: CommandSandbox | undefined
  readonly webAccess: boolean | undefined
  readonly commandNetwork: boolean | undefined
  readonly rememberCommandRules: boolean | undefined
  readonly places: ReadonlyArray<string> | undefined
  readonly harnesses: ReadonlyArray<string> | undefined
  readonly harnessPins: Readonly<Record<string, ManagedHarnessPin>>
  readonly providers: ReadonlyArray<string> | undefined
  readonly endpoints: Readonly<Record<string, string>>
  readonly dailyUsdPerPerson: number | undefined
  readonly plugins: ReadonlyArray<string> | undefined
  readonly requiredPlugins: ReadonlyArray<string>
  readonly localFolders: boolean | undefined
  readonly stdioMcpServers: boolean | undefined
  readonly mcpHosts: ReadonlyArray<string> | undefined
  readonly egressDestinations: ReadonlyArray<string> | undefined
  readonly webApp: boolean | undefined
  readonly phones: boolean | undefined
  readonly pairComputers: ManagedPairComputers | undefined
  readonly tailscale: boolean | undefined
  readonly hostedComputers: ReadonlyArray<string> | undefined
  readonly outsideOrganization: boolean | undefined
  readonly inboundDelegation: ManagedInboundDelegation | undefined
  readonly selfSignup: boolean | undefined
  readonly updates: Schema.Schema.Type<typeof ManagedUpdatesSchema> | undefined
  readonly releaseServer: string | undefined
  readonly telemetry: boolean | undefined
}

export type EffectiveManagedPolicy = {
  readonly sources: ReadonlyArray<ManagedPolicySource>
  readonly settings: Readonly<Record<string, EffectiveManagedSetting>>
  readonly limits: EffectiveManagedLimits
}

const SANDBOX_ORDER: ReadonlyArray<CommandSandbox> = ["workspace_write", "none"]
const PAIRING_ORDER: ReadonlyArray<ManagedPairComputers> = [
  "none",
  "organization",
  "any",
]
const DELEGATION_ORDER: ReadonlyArray<ManagedInboundDelegation> = [
  "refuse",
  "member_approval_required",
  "auto_accept",
]

const narrowest = <A>(
  order: ReadonlyArray<A>,
  left: A | undefined,
  right: A | undefined,
) =>
  left === undefined
    ? right
    : right === undefined
      ? left
      : order.indexOf(left) <= order.indexOf(right)
        ? left
        : right

const bothAllow = (left: boolean | undefined, right: boolean | undefined) =>
  left === undefined ? right : right === undefined ? left : left && right

const commonNames = (
  left: ReadonlyArray<string> | undefined,
  right: ReadonlyArray<string> | undefined,
) =>
  left === undefined
    ? right
    : right === undefined
      ? left
      : left.filter((name) => right.includes(name))

const smallest = (left: number | undefined, right: number | undefined) =>
  left === undefined
    ? right
    : right === undefined
      ? left
      : Math.min(left, right)

const NO_MANAGED_LIMITS: EffectiveManagedLimits = {
  maxChoice: undefined,
  commandSandbox: undefined,
  webAccess: undefined,
  commandNetwork: undefined,
  rememberCommandRules: undefined,
  places: undefined,
  harnesses: undefined,
  harnessPins: {},
  providers: undefined,
  endpoints: {},
  dailyUsdPerPerson: undefined,
  plugins: undefined,
  requiredPlugins: [],
  localFolders: undefined,
  stdioMcpServers: undefined,
  mcpHosts: undefined,
  egressDestinations: undefined,
  webApp: undefined,
  phones: undefined,
  pairComputers: undefined,
  tailscale: undefined,
  hostedComputers: undefined,
  outsideOrganization: undefined,
  inboundDelegation: undefined,
  selfSignup: undefined,
  updates: undefined,
  releaseServer: undefined,
  telemetry: undefined,
}

const narrowLimits = (
  held: EffectiveManagedLimits,
  source: ManagedPolicySource,
): EffectiveManagedLimits => {
  const limits = source.document.limits ?? {}
  const machine = source.layer === "machine"
  return {
    maxChoice: narrowest(
      SPACE_PERMISSION_CHOICE_ORDER,
      held.maxChoice,
      limits.permissions?.maxChoice,
    ),
    commandSandbox: narrowest(
      SANDBOX_ORDER,
      held.commandSandbox,
      limits.permissions?.commandSandbox,
    ),
    webAccess: bothAllow(held.webAccess, limits.permissions?.webAccess),
    commandNetwork: bothAllow(
      held.commandNetwork,
      limits.permissions?.commandNetwork,
    ),
    rememberCommandRules: bothAllow(
      held.rememberCommandRules,
      limits.permissions?.rememberCommandRules,
    ),
    places: commonNames(held.places, limits.places?.allowed),
    harnesses: commonNames(held.harnesses, limits.harnesses?.allowed),
    harnessPins: machine
      ? { ...held.harnessPins, ...limits.harnesses?.pins }
      : { ...limits.harnesses?.pins, ...held.harnessPins },
    providers: commonNames(held.providers, limits.models?.allowedProviders),
    endpoints: machine
      ? { ...held.endpoints, ...limits.models?.endpoints }
      : { ...limits.models?.endpoints, ...held.endpoints },
    dailyUsdPerPerson: smallest(
      held.dailyUsdPerPerson,
      limits.models?.budgets?.dailyUsdPerPerson,
    ),
    plugins: commonNames(held.plugins, limits.plugins?.allowed),
    requiredPlugins: [
      ...new Set([
        ...held.requiredPlugins,
        ...(limits.plugins?.required ?? []),
      ]),
    ],
    localFolders: bothAllow(held.localFolders, limits.plugins?.localFolders),
    stdioMcpServers: bothAllow(held.stdioMcpServers, limits.mcpServers?.stdio),
    mcpHosts: commonNames(held.mcpHosts, limits.mcpServers?.allowedHosts),
    egressDestinations: commonNames(
      held.egressDestinations,
      limits.egress?.allowedDestinations,
    ),
    webApp: bothAllow(held.webApp, limits.network?.webApp),
    phones: bothAllow(held.phones, limits.network?.phones),
    pairComputers: narrowest(
      PAIRING_ORDER,
      held.pairComputers,
      limits.network?.pairComputers,
    ),
    tailscale: bothAllow(held.tailscale, limits.network?.tailscale),
    hostedComputers: commonNames(
      held.hostedComputers,
      limits.network?.hostedComputers,
    ),
    outsideOrganization: bothAllow(
      held.outsideOrganization,
      limits.sharing?.outsideOrganization,
    ),
    inboundDelegation: narrowest(
      DELEGATION_ORDER,
      held.inboundDelegation,
      limits.sharing?.inboundDelegation,
    ),
    selfSignup: bothAllow(held.selfSignup, limits.accounts?.selfSignup),
    updates: machine ? limits.updates : held.updates,
    releaseServer: machine ? limits.releaseServer : held.releaseServer,
    telemetry: machine ? limits.telemetry : held.telemetry,
  }
}

const settingWins = (
  incoming: EffectiveManagedSetting,
  held: EffectiveManagedSetting | undefined,
) =>
  held === undefined ||
  (incoming.locked && !held.locked) ||
  (incoming.locked === held.locked && incoming.layer === "machine")

export function combineManagedPolicies(
  sources: ReadonlyArray<ManagedPolicySource>,
): EffectiveManagedPolicy {
  const settings: Record<string, EffectiveManagedSetting> = {}
  let limits = NO_MANAGED_LIMITS
  for (const source of sources) {
    limits = narrowLimits(limits, source)
    for (const [key, setting] of Object.entries(
      source.document.settings ?? {},
    )) {
      const incoming = {
        ...setting,
        layer: source.layer,
        organization: source.document.organization.name,
      }
      if (settingWins(incoming, settings[key])) settings[key] = incoming
    }
  }
  return { sources, settings, limits }
}

const ManagedPolicySummaryLimitsSchema = Schema.Struct({
  maxChoice: Schema.optionalKey(SpacePermissionChoiceSchema),
  commandSandbox: Schema.optionalKey(CommandSandboxSchema),
  webAccess: Schema.optionalKey(Schema.Boolean),
  commandNetwork: Schema.optionalKey(Schema.Boolean),
  rememberCommandRules: Schema.optionalKey(Schema.Boolean),
  places: Schema.optionalKey(Schema.Array(Text)),
  harnesses: Schema.optionalKey(Schema.Array(Text)),
  lockedHarnesses: Schema.optionalKey(Schema.Array(Text)),
  providers: Schema.optionalKey(Schema.Array(Text)),
  plugins: Schema.optionalKey(Schema.Array(Text)),
  requiredPlugins: Schema.optionalKey(Schema.Array(Text)),
  localFolders: Schema.optionalKey(Schema.Boolean),
  stdioMcpServers: Schema.optionalKey(Schema.Boolean),
  webApp: Schema.optionalKey(Schema.Boolean),
  phones: Schema.optionalKey(Schema.Boolean),
  pairComputers: Schema.optionalKey(ManagedPairComputersSchema),
  tailscale: Schema.optionalKey(Schema.Boolean),
  outsideOrganization: Schema.optionalKey(Schema.Boolean),
  selfSignup: Schema.optionalKey(Schema.Boolean),
  updatesMode: Schema.optionalKey(Schema.Literals(["auto", "off"])),
  telemetry: Schema.optionalKey(Schema.Boolean),
})

export const ManagedPolicySummarySchema = Schema.Struct({
  schemaVersion: Schema.Literal(MANAGED_POLICY_SUMMARY_SCHEMA_VERSION),
  sources: Schema.Array(
    Schema.Struct({
      layer: Schema.Literals(["machine", "organization"]),
      organization: Text,
      supportUrl: Schema.optionalKey(HttpsUrlSchema),
    }),
  ),
  lockedPaths: Schema.Array(
    Schema.Struct({
      path: Text,
      organization: Text,
    }),
  ),
  limits: ManagedPolicySummaryLimitsSchema,
})
export type ManagedPolicySummary = Schema.Schema.Type<
  typeof ManagedPolicySummarySchema
>

const decodeSummaryLimits = Schema.decodeUnknownSync(
  ManagedPolicySummaryLimitsSchema,
)

export function summarizeManagedPolicy(
  policy: EffectiveManagedPolicy,
): ManagedPolicySummary {
  const { limits } = policy
  const lockedHarnesses = Object.entries(limits.harnessPins)
    .filter(([, pin]) => pin.locked)
    .map(([harness]) => harness)
  return {
    schemaVersion: MANAGED_POLICY_SUMMARY_SCHEMA_VERSION,
    sources: policy.sources.map((source) => ({
      layer: source.layer,
      organization: source.document.organization.name,
      ...(source.document.organization.supportUrl === undefined
        ? {}
        : { supportUrl: source.document.organization.supportUrl }),
    })),
    lockedPaths: Object.entries(policy.settings)
      .filter(([, setting]) => setting.locked)
      .map(([path, setting]) => ({
        path,
        organization: setting.organization,
      })),
    limits: decodeSummaryLimits(
      Object.fromEntries(
        Object.entries({
          maxChoice: limits.maxChoice,
          commandSandbox: limits.commandSandbox,
          webAccess: limits.webAccess,
          commandNetwork: limits.commandNetwork,
          rememberCommandRules: limits.rememberCommandRules,
          places: limits.places,
          harnesses: limits.harnesses,
          lockedHarnesses:
            lockedHarnesses.length === 0 ? undefined : lockedHarnesses,
          providers: limits.providers,
          plugins: limits.plugins,
          requiredPlugins:
            limits.requiredPlugins.length === 0
              ? undefined
              : limits.requiredPlugins,
          localFolders: limits.localFolders,
          stdioMcpServers: limits.stdioMcpServers,
          webApp: limits.webApp,
          phones: limits.phones,
          pairComputers: limits.pairComputers,
          tailscale: limits.tailscale,
          outsideOrganization: limits.outsideOrganization,
          selfSignup: limits.selfSignup,
          updatesMode: limits.updates?.mode,
          telemetry: limits.telemetry,
        }).filter(([, value]) => value !== undefined),
      ),
    ),
  }
}

export function managedPathOwner(
  summary: Pick<ManagedPolicySummary, "lockedPaths"> | undefined,
  path: string,
) {
  return summary?.lockedPaths.find(
    (locked) =>
      locked.path === path ||
      locked.path.startsWith(`${path}.`) ||
      path.startsWith(`${locked.path}.`),
  )?.organization
}

export function isManagedPath(
  summary: Pick<ManagedPolicySummary, "lockedPaths"> | undefined,
  path: string,
) {
  return managedPathOwner(summary, path) !== undefined
}

export function managedPathDenial(
  summary: Pick<ManagedPolicySummary, "lockedPaths"> | undefined,
  path: string,
) {
  const organization = managedPathOwner(summary, path)
  return organization === undefined
    ? undefined
    : `${organization}'s policy sets this, so it cannot be changed here.`
}

export function managedOrganizations(
  summary: Pick<ManagedPolicySummary, "sources"> | undefined,
) {
  return [...new Set(summary?.sources.map((source) => source.organization))]
}

export function managedSummaryDenial(
  summary: Pick<ManagedPolicySummary, "sources"> | null | undefined,
  blocked: boolean,
  capability: string,
) {
  const organization = summary?.sources[0]?.organization
  return blocked && organization !== undefined
    ? managedCapabilityDenial(organization, capability)
    : undefined
}

export function managedSupportUrl(
  summary: Pick<ManagedPolicySummary, "sources"> | undefined,
) {
  return summary?.sources.find((source) => source.supportUrl !== undefined)
    ?.supportUrl
}

const PERMISSION_LABELS = {
  ask_for_approval: "asking for approval",
  approve_for_me: "approve for me",
  full_access: "full access",
} satisfies Record<SpacePermissionChoice, string>

export function managedCapabilityDenial(
  organization: string,
  capability: string,
) {
  return `${organization}'s policy does not allow ${capability}.`
}

export function managedPermissionDenial(
  summary: Pick<ManagedPolicySummary, "sources" | "limits"> | undefined,
  choice: SpacePermissionChoice,
) {
  const ceiling = summary?.limits.maxChoice
  const organization = summary?.sources[0]?.organization
  return ceiling === undefined ||
    organization === undefined ||
    !choiceAboveManagedCap(choice, ceiling)
    ? undefined
    : managedCapabilityDenial(organization, PERMISSION_LABELS[choice])
}

export const CollectivePolicyViewSchema = Schema.Struct({
  collective: CollectiveContextIdSchema,
  organization: Schema.NullOr(Text),
  blocked: Schema.NullOr(Text),
})

export const ManagedPolicyStateSchema = Schema.Struct({
  machine: Schema.NullOr(
    Schema.Struct({
      source: Text,
      fingerprint: Text,
      organization: Text,
    }),
  ),
  summary: Schema.NullOr(ManagedPolicySummarySchema),
  collectives: Schema.Array(CollectivePolicyViewSchema),
})
export type ManagedPolicyState = Schema.Schema.Type<
  typeof ManagedPolicyStateSchema
>

function versionParts(version: string) {
  return (version.split(/[-+]/u)[0] ?? "")
    .split(".")
    .map((part) => Number.parseInt(part, 10))
}

export function outerVersionAtLeast(version: string, minimum: string) {
  const have = versionParts(version)
  const need = versionParts(minimum)
  for (let index = 0; index < Math.max(have.length, need.length); index += 1) {
    const left = have[index] ?? 0
    const right = need[index] ?? 0
    if (Number.isNaN(left) || Number.isNaN(right)) return false
    if (left !== right) return left > right
  }
  return true
}

export function organizationPolicyBlock(input: {
  readonly policy: unknown
  readonly outerVersion: string
}) {
  const decoded = decodeManagedPolicyDocument(input.policy)
  if (Exit.isFailure(decoded))
    return {
      document: null,
      blocked:
        "This Space's organization set a policy this computer cannot read, so its Spaces stop here until this computer has a newer Outer.",
    }
  const document = decoded.value
  const name = document.organization.name
  if (
    document.minimumOuterVersion !== undefined &&
    !outerVersionAtLeast(input.outerVersion, document.minimumOuterVersion)
  )
    return {
      document,
      blocked: `${name}'s policy needs Outer ${document.minimumOuterVersion} or newer, so its Spaces stop here until this computer has a newer Outer.`,
    }
  const problems = organizationPolicyProblems(document)
  return problems.length > 0
    ? {
        document,
        blocked: `${name}'s policy cannot be enforced here: ${problems.join(" ")}`,
      }
    : { document, blocked: null }
}

export const COLLECTIVE_POLICY_SIGNATURE_DOMAIN =
  "outer.collective-policy.v1" as const

export const CollectivePolicyRecordSchema = Schema.Struct({
  recordId: Schema.String.check(
    Schema.isPattern(/^pol_[a-z0-9][a-z0-9_-]{5,95}$/u),
  ),
  policy: FleetFactJsonValueSchema,
  signedAt: SpaceTimestampSchema,
  signer: ContextIdentityRefSchema,
  signerKeyId: Text,
  signature: Text,
}).annotate(SIGNED_CONTRACT_BODY)
export type CollectivePolicyRecord = Schema.Schema.Type<
  typeof CollectivePolicyRecordSchema
>

export function collectivePolicySigningBytes(input: {
  readonly collectiveContextId: string
  readonly record: Omit<CollectivePolicyRecord, "signature">
}): Uint8Array {
  return new TextEncoder().encode(
    canonicalJson({
      domain: COLLECTIVE_POLICY_SIGNATURE_DOMAIN,
      collectiveContextId: input.collectiveContextId,
      record: input.record,
    }),
  )
}

export function verifyCollectivePolicyRecord(input: {
  readonly collectiveContextId: string
  readonly record: CollectivePolicyRecord
  readonly signer: ContextMemberView | null
}) {
  return Effect.gen(function* () {
    const crypto = yield* FleetEd25519Verifier
    const device =
      input.signer === null ||
      input.signer.contextIdentityId !== input.record.signer.contextIdentityId
        ? undefined
        : contextMemberAt(
            input.signer,
            input.record.signerKeyId,
            input.record.signedAt,
          )
    if (device === undefined) return false
    const { signature, ...unsigned } = input.record
    return yield* crypto.verifyEd25519({
      payload: collectivePolicySigningBytes({
        collectiveContextId: input.collectiveContextId,
        record: unsigned,
      }),
      publicKeyMultibase: device.key.publicKeyMultibase,
      signature,
    })
  })
}

export const CollectivePolicyInputSchema = Schema.Struct({
  schemaVersion: Schema.Literal(COLLECTIVE_MANAGEMENT_SCHEMA_VERSION),
  commandId: Text,
  policy: FleetFactJsonValueSchema,
})

export type ManagedSettingsFile = "settings.json" | "space.json"

type ManagedSettingEntry = {
  readonly key: string
  readonly segments: ReadonlyArray<string>
  readonly setting: EffectiveManagedSetting
}

function managedSettingEntries(
  policy: EffectiveManagedPolicy,
  file: ManagedSettingsFile,
): ReadonlyArray<ManagedSettingEntry> {
  return Object.entries(policy.settings).flatMap(([key, setting]) => {
    const [settingFile, path] = key.split(":")
    return settingFile === file && path !== undefined
      ? [{ key, segments: path.split("."), setting }]
      : []
  })
}

type ManagedSettingsTree = Schema.Schema.Type<typeof FleetFactJsonValueSchema>
type ManagedSettingsBranch = Readonly<Record<string, ManagedSettingsTree>>

const decodeManagedSettingsTree = Schema.decodeUnknownSync(
  Schema.fromJsonString(FleetFactJsonValueSchema),
)

function managedSettingsBranch(
  tree: ManagedSettingsTree | undefined,
): ManagedSettingsBranch | undefined {
  return tree === undefined ||
    tree === null ||
    !Predicate.isObject(tree) ||
    Array.isArray(tree)
    ? undefined
    : tree
}

function pathValue(
  tree: ManagedSettingsTree | undefined,
  segments: ReadonlyArray<string>,
): ManagedSettingsTree | undefined {
  let held = tree
  for (const segment of segments) held = managedSettingsBranch(held)?.[segment]
  return held
}

function withPathValue(
  tree: ManagedSettingsTree | undefined,
  segments: ReadonlyArray<string>,
  value: ManagedSettingsTree,
): ManagedSettingsTree {
  const [head, ...rest] = segments
  if (head === undefined) return value
  const branch = managedSettingsBranch(tree) ?? {}
  return { ...branch, [head]: withPathValue(branch[head], rest, value) }
}

export type ManagedSettingsDocument =
  | AccountSettings
  | ManagedSettingsTree
  | Pick<SpaceRules, "law">
  | SpaceRules

export function managesSettingsFile(
  policy: Pick<EffectiveManagedPolicy, "settings">,
  file: ManagedSettingsFile,
) {
  return Object.keys(policy.settings).some((key) => key.startsWith(`${file}:`))
}

export function overlayManagedSettings(input: {
  readonly file: ManagedSettingsFile
  readonly value: ManagedSettingsDocument
  readonly policy: EffectiveManagedPolicy
}) {
  let held = decodeManagedSettingsTree(JSON.stringify(input.value))
  for (const entry of managedSettingEntries(input.policy, input.file)) {
    if (
      namesFieldOfEntry(input.file, entry.segments) &&
      pathValue(held, entry.segments.slice(0, 2)) === undefined
    )
      continue
    if (entry.setting.locked || pathValue(held, entry.segments) === undefined)
      held = withPathValue(held, entry.segments, entry.setting.value)
  }
  return held
}

export function managedSettingRefusal(organization: string, path: string) {
  return `${organization}'s policy locks ${path}, so this change was not applied.`
}

const sameManagedValue = (
  left: ManagedSettingsTree | undefined,
  right: ManagedSettingsTree | undefined,
) => canonicalJson(left ?? null) === canonicalJson(right ?? null)

export function managedWriteRefusals(input: {
  readonly file: ManagedSettingsFile
  readonly value: ManagedSettingsDocument
  readonly before: ManagedSettingsDocument
  readonly policy: EffectiveManagedPolicy
}): ReadonlyArray<{ readonly path: string; readonly message: string }> {
  const tree = decodeManagedSettingsTree(JSON.stringify(input.value))
  const stored = decodeManagedSettingsTree(JSON.stringify(input.before))
  return managedSettingEntries(input.policy, input.file).flatMap((entry) => {
    if (!entry.setting.locked) return []
    const written = pathValue(tree, entry.segments)
    return written === undefined ||
      sameManagedValue(written, entry.setting.value) ||
      sameManagedValue(written, pathValue(stored, entry.segments))
      ? []
      : [
          {
            path: entry.key,
            message: managedSettingRefusal(
              entry.setting.organization,
              entry.key,
            ),
          },
        ]
  })
}

function withoutPath(
  tree: ManagedSettingsTree,
  segments: ReadonlyArray<string>,
): ManagedSettingsTree {
  const [head, ...rest] = segments
  const branch = managedSettingsBranch(tree)
  if (head === undefined || branch === undefined || !(head in branch))
    return tree
  const { [head]: held = null, ...others } = branch
  return rest.length === 0
    ? others
    : { ...others, [head]: withoutPath(held, rest) }
}

export function withStoredManagedValues(input: {
  readonly file: ManagedSettingsFile
  readonly value: ManagedSettingsDocument
  readonly before: ManagedSettingsDocument
  readonly policy: EffectiveManagedPolicy
}) {
  const stored = decodeManagedSettingsTree(JSON.stringify(input.before))
  let held = decodeManagedSettingsTree(JSON.stringify(input.value))
  let changed = false
  for (const entry of managedSettingEntries(input.policy, input.file)) {
    const written = pathValue(held, entry.segments)
    const kept = pathValue(stored, entry.segments)
    if (
      !entry.setting.locked ||
      written === undefined ||
      !sameManagedValue(written, entry.setting.value) ||
      sameManagedValue(written, kept)
    )
      continue
    held =
      kept === undefined
        ? withoutPath(held, entry.segments)
        : withPathValue(held, entry.segments, kept)
    changed = true
  }
  return changed ? { tree: held } : null
}

export function organizationOfLimit(
  policy: Pick<EffectiveManagedPolicy, "sources">,
  sets: (limits: ManagedPolicyLimits) => boolean,
) {
  return (
    policy.sources.find((source) => sets(source.document.limits ?? {}))
      ?.document.organization.name ??
    policy.sources[0]?.document.organization.name ??
    "Your organization"
  )
}

export function managedPlaceDenial(
  policy: Pick<EffectiveManagedPolicy, "sources">,
  placeId: string,
) {
  return managedCapabilityDenial(
    organizationOfLimit(policy, (limits) => limits.places !== undefined),
    `the ${placeId} place`,
  )
}

export function managedPlaceDenialOf(
  policy: EffectiveManagedPolicy | null | undefined,
) {
  const allowed = policy?.limits.places
  return policy === null || policy === undefined || allowed === undefined
    ? undefined
    : (placeId: string) =>
        allowed.includes(placeId)
          ? undefined
          : managedPlaceDenial(policy, placeId)
}

export function managedCap(
  policy: Pick<EffectiveManagedPolicy, "limits"> | null | undefined,
  place?: { readonly confinement?: string | undefined } | null,
): ManagedPermissionCap | undefined {
  if (policy === null || policy === undefined) return undefined
  const runsUnconfined =
    policy.limits.commandSandbox === "workspace_write" &&
    place?.confinement === "unconfined"
  return {
    maxChoice: narrowest(
      SPACE_PERMISSION_CHOICE_ORDER,
      policy.limits.maxChoice,
      runsUnconfined ? "approve_for_me" : undefined,
    ),
    webAccess: policy.limits.webAccess,
    commandNetwork:
      policy.limits.egressDestinations !== undefined &&
      place?.confinement === "unconfined"
        ? false
        : policy.limits.commandNetwork,
  }
}

export type ManagedPluginFacts = {
  readonly id: string
  readonly displayName: string
  readonly kind: "exempt" | "harness" | "provider" | "plugin"
  readonly processorIds: ReadonlyArray<string>
  readonly privateNetwork: boolean
}

export function managedPluginDenial(
  policy: EffectiveManagedPolicy,
  plugin: ManagedPluginFacts,
) {
  const { limits } = policy
  if (plugin.privateNetwork && limits.tailscale === false)
    return managedCapabilityDenial(
      organizationOfLimit(
        policy,
        (set) => set.network?.tailscale !== undefined,
      ),
      `the ${plugin.displayName} private network`,
    )
  if (plugin.kind === "exempt") return undefined
  if (limits.requiredPlugins.includes(plugin.id)) return undefined
  const denied = (
    sets: (limits: ManagedPolicyLimits) => boolean,
    what: string,
  ) => managedCapabilityDenial(organizationOfLimit(policy, sets), what)
  if (plugin.kind === "harness")
    return limits.harnesses === undefined ||
      limits.harnesses.includes(plugin.id) ||
      plugin.processorIds.some((id) => limits.harnesses?.includes(id))
      ? undefined
      : denied(
          (set) => set.harnesses?.allowed !== undefined,
          `the ${plugin.displayName} harness`,
        )
  if (plugin.kind === "provider")
    return limits.providers === undefined ||
      limits.providers.includes(plugin.id)
      ? undefined
      : denied(
          (set) => set.models?.allowedProviders !== undefined,
          `the ${plugin.displayName} model provider`,
        )
  return limits.plugins === undefined || limits.plugins.includes(plugin.id)
    ? undefined
    : denied(
        (set) => set.plugins?.allowed !== undefined,
        `the ${plugin.displayName} plugin`,
      )
}

export function managedPluginRequired(
  policy: EffectiveManagedPolicy,
  pluginId: string,
  displayName: string,
) {
  return policy.limits.requiredPlugins.includes(pluginId)
    ? `${organizationOfLimit(policy, (set) => set.plugins?.required?.includes(pluginId) === true)}'s policy requires the ${displayName} plugin, so it stays on.`
    : undefined
}

const managedNetworkDenial = (
  policy: EffectiveManagedPolicy,
  sets: (limits: ManagedPolicyLimits) => boolean,
  capability: string,
) => managedCapabilityDenial(organizationOfLimit(policy, sets), capability)

export function managedWebAppDenial(policy: EffectiveManagedPolicy) {
  return policy.limits.webApp === false
    ? managedNetworkDenial(
        policy,
        (set) => set.network?.webApp !== undefined,
        "reaching Outer from a web browser",
      )
    : undefined
}

export function managedPhoneDenial(policy: EffectiveManagedPolicy) {
  return policy.limits.phones === false
    ? managedNetworkDenial(
        policy,
        (set) => set.network?.phones !== undefined,
        "connecting a phone",
      )
    : undefined
}

export function managedPairingDenial(
  policy: EffectiveManagedPolicy,
  isMember: boolean,
) {
  const mode = policy.limits.pairComputers
  return mode === "none" || (mode === "organization" && !isMember)
    ? managedNetworkDenial(
        policy,
        (set) => set.network?.pairComputers !== undefined,
        mode === "none"
          ? "pairing computers"
          : "pairing computers outside the organization",
      )
    : undefined
}

export function managedHostedComputerDenial(
  policy: EffectiveManagedPolicy,
  providerId: string,
) {
  const allowed = policy.limits.hostedComputers
  return allowed === undefined || allowed.includes(providerId)
    ? undefined
    : managedNetworkDenial(
        policy,
        (set) => set.network?.hostedComputers !== undefined,
        `hosted computers from ${providerId}`,
      )
}

export function managedSharingDenial(
  policy: EffectiveManagedPolicy,
  isMember: boolean,
) {
  return policy.limits.outsideOrganization === false && !isMember
    ? managedCapabilityDenial(
        organizationOfLimit(
          policy,
          (set) => set.sharing?.outsideOrganization !== undefined,
        ),
        "sharing with someone outside the organization",
      )
    : undefined
}

export function managedSelfSignupDenial(policy: EffectiveManagedPolicy) {
  return policy.limits.selfSignup === false
    ? managedCapabilityDenial(
        organizationOfLimit(
          policy,
          (set) => set.accounts?.selfSignup !== undefined,
        ),
        "people making their own accounts",
      )
    : undefined
}

export function managedInboundDelegation(
  policy: EffectiveManagedPolicy,
  held: ManagedInboundDelegation,
) {
  return (
    narrowest(DELEGATION_ORDER, policy.limits.inboundDelegation, held) ?? held
  )
}

export function managedLocalFolderDenial(policy: EffectiveManagedPolicy) {
  return policy.limits.localFolders === false
    ? managedCapabilityDenial(
        organizationOfLimit(
          policy,
          (set) => set.plugins?.localFolders !== undefined,
        ),
        "plugins from a folder on this computer",
      )
    : undefined
}

export function managedProviderDenial(
  policy: EffectiveManagedPolicy,
  providerId: string,
) {
  const allowed = policy.limits.providers
  return allowed === undefined || allowed.includes(providerId)
    ? undefined
    : managedCapabilityDenial(
        organizationOfLimit(
          policy,
          (set) => set.models?.allowedProviders !== undefined,
        ),
        `the ${providerId} model provider`,
      )
}

export function managedHostMatches(
  patterns: ReadonlyArray<string>,
  host: string,
) {
  const name = host.toLowerCase().replace(/\.$/u, "")
  return patterns.some((raw) => {
    const pattern = raw.toLowerCase()
    return pattern.startsWith("*.")
      ? name.endsWith(pattern.slice(1)) && name.length > pattern.length - 1
      : name === pattern
  })
}

export function managedDestinationDenial(
  policy: EffectiveManagedPolicy,
  host: string,
) {
  const allowed = policy.limits.egressDestinations
  return allowed === undefined || managedHostMatches(allowed, host)
    ? undefined
    : managedCapabilityDenial(
        organizationOfLimit(
          policy,
          (set) => set.egress?.allowedDestinations !== undefined,
        ),
        `reaching ${host}`,
      )
}

export function managedMcpServerDenial(
  policy: EffectiveManagedPolicy,
  server: {
    readonly serverId: string
    readonly url?: string | undefined
  },
) {
  const { stdioMcpServers, mcpHosts } = policy.limits
  if (server.url === undefined)
    return stdioMcpServers === false
      ? managedCapabilityDenial(
          organizationOfLimit(
            policy,
            (set) => set.mcpServers?.stdio !== undefined,
          ),
          `the local MCP server ${server.serverId}`,
        )
      : undefined
  if (mcpHosts === undefined) return undefined
  const host = URL.canParse(server.url) ? new URL(server.url).hostname : ""
  return managedHostMatches(mcpHosts, host)
    ? undefined
    : managedCapabilityDenial(
        organizationOfLimit(
          policy,
          (set) => set.mcpServers?.allowedHosts !== undefined,
        ),
        `the MCP server ${server.serverId} on ${host || server.url}`,
      )
}

export function managedHarnessEnvironment(
  policy: EffectiveManagedPolicy | null | undefined,
  harness: ReadonlyArray<string>,
) {
  const pins = policy?.limits.harnessPins
  if (pins === undefined) return undefined
  const pin = harness.flatMap((id) => pins[id] ?? [])[0]
  return pin?.place === undefined || pin.place.length === 0
    ? undefined
    : pin.place
}

export function managedHarnessLocked(
  policy: EffectiveManagedPolicy | null | undefined,
  harness: ReadonlyArray<string>,
) {
  const pins = policy?.limits.harnessPins
  return pins !== undefined && harness.some((id) => pins[id]?.locked === true)
}

export function managedHarnessDenial(
  policy: EffectiveManagedPolicy,
  harness: string,
) {
  return managedHarnessLocked(policy, [harness])
    ? `${organizationOfLimit(policy, (set) => set.harnesses?.pins?.[harness] !== undefined)}'s policy sets how the ${harness} harness runs, so this change was not applied.`
    : undefined
}

export function managedModelEndpoint(
  policy: EffectiveManagedPolicy | null | undefined,
  providerId: string,
) {
  return policy?.limits.endpoints[providerId]
}

export function managedPermissionWriteRefusal(input: {
  readonly policy: EffectiveManagedPolicy
  readonly placeId: string
  readonly choice: SpacePermissionChoice | undefined
  readonly webAccess:
    | {
        readonly enabled: boolean
        readonly commandNetwork?: boolean | undefined
      }
    | undefined
}) {
  const { limits } = input.policy
  const organization = (sets: (limits: ManagedPolicyLimits) => boolean) =>
    organizationOfLimit(input.policy, sets)
  if (
    input.choice !== undefined &&
    choiceAboveManagedCap(input.choice, limits.maxChoice)
  )
    return managedCapabilityDenial(
      organization((set) => set.permissions?.maxChoice !== undefined),
      PERMISSION_LABELS[input.choice],
    )
  if (input.webAccess?.enabled === true && limits.webAccess === false)
    return managedCapabilityDenial(
      organization((set) => set.permissions?.webAccess !== undefined),
      `web access in the ${input.placeId} place`,
    )
  if (
    input.webAccess?.enabled === true &&
    input.webAccess.commandNetwork !== false &&
    limits.commandNetwork === false
  )
    return managedCapabilityDenial(
      organization((set) => set.permissions?.commandNetwork !== undefined),
      `network access for commands in the ${input.placeId} place`,
    )
  return undefined
}
