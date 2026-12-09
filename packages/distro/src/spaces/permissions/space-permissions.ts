import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { spaceStanding } from "#outer/spaces/space-standing"
import { placeKey } from "@outer/gate/contracts/place"
import { callableAdmissionExposure } from "@outer/gate/contracts/callable-admission"
import type { SpaceNetworkPosture } from "@outer/gate/contracts/execution-egress"
import { GATEWAY_API_OPERATION_INVENTORY } from "@outer/gate/contracts/gateway-api-operation-inventory"
import {
  type OwnerPrincipalRef,
  ownerPrincipalRefsEqual,
} from "@outer/gate/contracts/owner-principal"
import {
  type SpaceRules,
  SpaceRulesPoliciesSchema,
} from "@outer/gate/contracts/space-rules"
import { SpaceRulesStore } from "#outer/spaces/space-rules"
import {
  SPACE_PERMISSIONS_SCHEMA_VERSION,
  type SpacePermissionCategory,
  type SpacePermissionCategoryReport,
  type SpacePermissionChangeOperationId,
  type SpacePermissionChangeRef,
  type SpacePermissionEntry,
  SpacePermissionCategoryReportSchema,
  type SpacePermissionSource,
  type SpacePermissions,
  SpacePermissionsSchema,
  spacePermissionCategoryOf,
} from "@outer/gate/contracts/space-permissions"
import { Clock, Data, Effect, Option, Schema } from "effect"
import { ContextIdentityPersistenceRepository } from "#outer/database/context-identity-repository"
import { TaskPlaceAuthority } from "#outer/execution-host/task-place"
import { activeRuntimePlanForUser } from "#outer/runtime/effective-plan"
import {
  activeSpaceMemberships,
  connectedProviderAccounts,
  principalIdOf,
  principalOfRow,
  type SpacePermissionSpaceRow,
  spaceFolderAccounts,
  spacesMatchingRef,
} from "#outer/spaces/permissions/space-permission-sources"
import { listActiveDistributionProviderAuthDefinitionsForUser } from "#outer/users/services/provider-auth-catalog"

export class SpacePermissionsReadError extends Data.TaggedError(
  "SpacePermissionsReadError",
)<{
  readonly code: "not_found" | "ambiguous" | "invalid"
  readonly message: string
  readonly cause?: unknown
}> {}

type Access = "owner" | "member"

type ReadContext = {
  readonly space: SpacePermissionSpaceRow
  readonly owner: OwnerPrincipalRef
  readonly ownerPersonId: string | null
  readonly viewer: OwnerPrincipalRef
  readonly access: Access
  readonly now: string
}

type EntryInput = Omit<
  SpacePermissionEntry,
  "category" | "changeable" | "change"
> & {
  readonly change: SpacePermissionChangeRef | undefined
}

function entry(input: EntryInput): SpacePermissionEntry {
  return {
    ...input,
    category: spacePermissionCategoryOf(input.detail.kind),
    changeable: input.change !== undefined,
    change: input.change ?? null,
  }
}

function operationOf(operationId: SpacePermissionChangeOperationId) {
  return GATEWAY_API_OPERATION_INVENTORY.find(
    (operation) => operation.operationId === operationId,
  )
}

function changeRef(input: {
  readonly allowed: boolean
  readonly operationId: SpacePermissionChangeOperationId
  readonly parameters?: Readonly<Record<string, string>>
  readonly commandKind?: string
}): SpacePermissionChangeRef | undefined {
  if (!input.allowed) return undefined
  const operation = operationOf(input.operationId)
  if (operation === undefined || operation.consequenceClass === "read")
    return undefined
  const parameters = input.parameters ?? {}
  if (operation.pathParameters.some((name) => parameters[name] === undefined))
    return undefined
  return {
    operationId: input.operationId,
    method: operation.method,
    path: operation.path.replace(/\{([^}]+)\}/gu, (_, name: string) =>
      encodeURIComponent(parameters[name] ?? ""),
    ),
    commandKind: input.commandKind ?? null,
  }
}

function unavailable(
  category: SpacePermissionCategory,
  reason: string,
): SpacePermissionCategoryReport {
  return { category, status: "unavailable", reason }
}

function available(
  category: SpacePermissionCategory,
  entries: ReadonlyArray<SpacePermissionEntry>,
): SpacePermissionCategoryReport {
  return { category, status: "available", entries }
}

const decodeCategoryReport = Schema.decodeUnknownEffect(
  SpacePermissionCategoryReportSchema,
)

function reportOrUnavailable<E, R>(
  category: SpacePermissionCategory,
  reason: string,
  effect: Effect.Effect<SpacePermissionCategoryReport, E, R>,
) {
  return effect.pipe(
    Effect.flatMap((report) =>
      decodeCategoryReport(report, { onExcessProperty: "error" }),
    ),
    Effect.filterOrFail(
      (report) => report.category === category,
      (report) =>
        new SpacePermissionsReadError({
          code: "invalid",
          message: `The ${category} category read reported ${report.category}.`,
        }),
    ),
    Effect.catch((cause) =>
      Effect.logWarning("A Space permission category could not be read.", {
        category,
        cause,
      }).pipe(Effect.as(unavailable(category, reason))),
    ),
  )
}

type DeclaredPolicies = {
  readonly policies: SpaceRules["policies"]
  readonly source: SpacePermissionSource
  readonly stored: boolean
}

const storedRules = (context: ReadContext) =>
  SpaceRulesStore.use((store) => store.current(context.space.id)).pipe(
    Effect.map(Option.some),
    Effect.catchIf(
      (cause) => cause.code === "rules_missing",
      () => Effect.succeed(Option.none()),
    ),
  )

const hasStoredModule = (context: ReadContext) =>
  storedRules(context).pipe(Effect.map(Option.isSome))

const declaredPolicies = (context: ReadContext) =>
  Effect.gen(function* () {
    const stored = yield* storedRules(context)
    if (Option.isSome(stored))
      return Option.some<DeclaredPolicies>({
        policies: stored.value.rules.policies,
        source: {
          record: "space_rules",
          ref: `space:${context.space.id}`,
          revision: stored.value.revision.versionId,
        },
        stored: true,
      })
    if (context.ownerPersonId === null) return Option.none<DeclaredPolicies>()
    const plan = yield* activeRuntimePlanForUser(context.ownerPersonId)
    const planned = plan.spaceModules.find(
      (candidate) => candidate.space.slug === context.space.slug,
    )
    if (planned === undefined) return Option.none<DeclaredPolicies>()
    const policies = yield* Schema.decodeUnknownEffect(
      SpaceRulesPoliciesSchema,
    )(planned.space.manifest.policies ?? {}, { onExcessProperty: "error" })
    return Option.some<DeclaredPolicies>({
      policies,
      source: {
        record: "product_plan_space_manifest",
        ref: `${plan.identity.id}:space:${planned.space.slug}`,
        revision: null,
      },
      stored: false,
    })
  })

const NETWORK_SUMMARIES = {
  open: "It reaches the public internet only through Outer's broker. The home network and tailnet are blocked, and every connection gets a receipt.",
  locked: "It reaches only destinations that were explicitly granted.",
  direct:
    "It has a plain network connection: it can reach the home network, services on this Mac and probably the tailnet, with no record of connections.",
} as const satisfies Record<SpaceNetworkPosture, string>

function executionCategory(context: ReadContext) {
  return Effect.gen(function* () {
    const places = yield* TaskPlaceAuthority
    const space = yield* places.space(context.space.id)
    const declarations = yield* places.declarations
    const stored = yield* hasStoredModule(context)
    return available(
      "execution",
      (space.places?.attached ?? []).map((attachment) => {
        const declaration = declarations.get(
          placeKey(attachment.placeId, attachment.computer.computerId),
        )
        const name = `${declaration?.displayName ?? attachment.placeId} on ${declaration?.hostName ?? attachment.computer.computerId}`
        const first = space.places?.agents[0]
        const isDefault =
          first?.placeId === attachment.placeId &&
          first.host?.computerId === attachment.computer.computerId
        return entry({
          id: `attached_place:${context.space.id}:${attachment.placeId}@${attachment.computer.computerId}`,
          summary: `${name} is attached${isDefault ? " and is the default where this Space's Tasks run" : ""}.${attachment.ownedBy === null ? "" : " It is its owner's own place, so it runs only Tasks that person authors, with that person's own logins."}${attachment.network === undefined ? "" : ` ${NETWORK_SUMMARIES[attachment.network]}`}`,
          grantedBy: attachment.ownedBy,
          grantedAt: null,
          change: changeRef({
            allowed: context.access === "owner" && stored,
            operationId: "users.me.spaces.executionSettings.configure",
            parameters: { spaceSlug: context.space.slug },
            commandKind: "configure_place",
          }),
          source: {
            record: "space_rules",
            ref: `space:${context.space.id}`,
            revision: null,
          },
          detail: {
            kind: "attached_place",
            placeId: attachment.placeId,
            isDefault,
            ownedBy: attachment.ownedBy,
            network: attachment.network ?? null,
          },
        })
      }),
    )
  })
}

function accountNameOf(principal: OwnerPrincipalRef) {
  return Effect.gen(function* () {
    if (principal.kind !== "context_identity") return null
    const binding =
      yield* (yield* ContextIdentityPersistenceRepository).getActiveLocalAuthBindingForContext(
        {
          kind: "context_identity",
          contextIdentityId: principal.contextIdentityId,
        },
      )
    return binding?.localAuthUserId ?? null
  })
}

function visibleAccountNameOf(
  context: ReadContext,
  principal: OwnerPrincipalRef,
) {
  return context.access === "owner" ||
    ownerPrincipalRefsEqual(principal, context.viewer)
    ? accountNameOf(principal)
    : Effect.succeed(null)
}

function membersCategory(context: ReadContext) {
  return Effect.gen(function* () {
    const ownerEntry = entry({
      id: `space_member:${context.owner.kind}:${principalIdOf(context.owner)}`,
      summary:
        "Owns this Space. The owner decides its settings and Space-wide permissions, and has no authority over a member's own Tasks.",
      grantedBy: null,
      grantedAt: context.space.createdAt,
      change: undefined,
      source: {
        record: "space_ownership",
        ref: context.space.id,
        revision: null,
      },
      detail: {
        kind: "space_member",
        principal: context.owner,
        accountName: yield* visibleAccountNameOf(context, context.owner),
        role: "owner",
      },
    })
    const memberships = yield* activeSpaceMemberships(context.space.id)
    const members: SpacePermissionEntry[] = []
    for (const membership of memberships) {
      const principal = principalOfRow(
        membership.principalKind,
        membership.principalId,
      )
      if (ownerPrincipalRefsEqual(principal, context.owner)) continue
      members.push(
        entry({
          id: `space_member:${principal.kind}:${membership.principalId}`,
          summary:
            "A member of this shared Space. Their requests run under the Space's rules and their own authority, and they steer or cancel only Tasks they asked for.",
          grantedBy: null,
          grantedAt: membership.createdAt,
          change: undefined,
          source: {
            record: "space_membership",
            ref: membership.membershipId,
            revision: membership.membershipRevisionId,
          },
          detail: {
            kind: "space_member",
            principal,
            accountName: yield* visibleAccountNameOf(context, principal),
            role: "member",
          },
        }),
      )
    }
    return available("members", [ownerEntry, ...members])
  })
}

function processorsCategory(context: ReadContext) {
  return Effect.gen(function* () {
    const declared = yield* declaredPolicies(context)
    if (Option.isNone(declared))
      return unavailable(
        "processors",
        "This Space has neither a stored declaration nor a product plan manifest, so no agent runtime or model selection is recorded for it.",
      )
    const { policies, source, stored } = declared.value
    const defaults = policies.executionDefaults
    const selection = defaults?.processorSelection ?? { mode: "all" as const }
    const settingsChange = (commandKind: "set_defaults" | "select_execution") =>
      changeRef({
        allowed: context.access === "owner" && stored,
        operationId: "users.me.spaces.executionSettings.configure",
        parameters: { spaceSlug: context.space.slug },
        commandKind,
      })
    const storedNote = stored
      ? ""
      : " It can be changed once this Space has a stored declaration."
    const entries: SpacePermissionEntry[] = [
      entry({
        id: `processor_selection:${context.space.id}`,
        summary:
          selection.mode === "all"
            ? `Tasks here may use every agent runtime this gateway has connected.${defaults === undefined ? " No selection is recorded, so none is excluded." : ""}${storedNote}`
            : `Tasks here may use only these agent runtimes: ${selection.processorIds.join(", ")}.${storedNote}`,
        grantedBy: null,
        grantedAt: null,
        change: settingsChange("set_defaults"),
        source,
        detail: {
          kind: "processor_selection",
          mode: selection.mode,
          processorIds:
            selection.mode === "selected" ? selection.processorIds : [],
        },
      }),
    ]
    const models = defaults?.modelSelection ?? { mode: "all" as const }
    entries.push(
      entry({
        id: `model_selection:${context.space.id}`,
        summary:
          models.mode === "all"
            ? `Tasks here may use every model their agent runtimes reach.${storedNote}`
            : `Tasks here may use only these models: ${models.modelRouteRefs.map((route) => `${route.routeId} through ${route.accessProviderId}`).join(", ")}.${storedNote}`,
        grantedBy: null,
        grantedAt: null,
        change: settingsChange("set_defaults"),
        source,
        detail: {
          kind: "model_selection",
          mode: models.mode,
          modelRouteRefs:
            models.mode === "selected" ? models.modelRouteRefs : [],
        },
      }),
    )
    const spaceDefault = defaults?.default
    if (spaceDefault !== undefined)
      entries.push(
        entry({
          id: `model_route:${context.space.id}`,
          summary: `A Task that names no runtime runs on ${spaceDefault.processorId} with ${spaceDefault.modelRouteRef.routeId} through ${spaceDefault.modelRouteRef.accessProviderId}, the Space's default.${storedNote}`,
          grantedBy: null,
          grantedAt: null,
          change: settingsChange("select_execution"),
          source,
          detail: {
            kind: "model_route",
            processorId: spaceDefault.processorId,
            accessProviderId: spaceDefault.modelRouteRef.accessProviderId,
            routeId: spaceDefault.modelRouteRef.routeId,
          },
        }),
      )
    return available("processors", entries)
  })
}

function callablesCategory(context: ReadContext) {
  return Effect.gen(function* () {
    const declared = yield* declaredPolicies(context)
    if (Option.isNone(declared))
      return unavailable(
        "callables",
        "This Space has neither a stored declaration nor a product plan manifest, so no tool or callable policy is recorded for it.",
      )
    const { policies, source } = declared.value
    const entries: SpacePermissionEntry[] = []
    const admissions = policies.callableAdmission?.entries ?? []
    if (admissions.length === 0)
      entries.push(
        entry({
          id: `callable_defaults:${context.space.id}`,
          summary:
            "No tool or callable restriction is recorded for this Space, so Tasks here may use the tools and callables the gateway offers them. Nothing is turned off.",
          grantedBy: null,
          grantedAt: null,
          change: changeRef({
            allowed: context.access === "owner",
            operationId: "users.me.spaces.moduleMutations.apply",
            parameters: { spaceSlug: context.space.slug },
            commandKind: "callable.admission.replace",
          }),
          source,
          detail: { kind: "callable_defaults", restricted: false },
        }),
      )
    for (const admission of admissions)
      entries.push(
        entry({
          id: `callable_admission:${admission.address}`,
          summary:
            callableAdmissionExposure({ entry: admission, codeMode: true }) ===
            "off"
              ? `Tasks here may not call ${admission.displayName} (${admission.source.group}); it is turned off.`
              : `Tasks here may call ${admission.displayName} (${admission.source.group}).`,
          grantedBy: null,
          grantedAt: null,
          change: changeRef({
            allowed: context.access === "owner",
            operationId: "users.me.spaces.moduleMutations.apply",
            parameters: { spaceSlug: context.space.slug },
            commandKind: "callable.admission.replace",
          }),
          source,
          detail: {
            kind: "callable_admission",
            address: admission.address,
            displayName: admission.displayName,
            sourceGroup: admission.source.group,
            ...(admission.exposure === undefined
              ? {}
              : { exposure: admission.exposure }),
          },
        }),
      )
    return available("callables", entries)
  })
}

const decodeProviderAccountKind = Schema.decodeUnknownOption(
  Schema.Literals(["api_key", "oauth", "token"]),
)

const PROVIDER_ACCOUNT_KIND_WORDS = {
  api_key: "API key",
  oauth: "sign-in",
  token: "token",
  unknown: "unknown kind",
} as const
const decodeFolderAccountKind = Schema.decodeUnknownOption(
  Schema.Literals(["secret_binding", "app_connection", "external_session"]),
)

function accountsCategory(context: ReadContext) {
  return Effect.gen(function* () {
    const entries: SpacePermissionEntry[] = []
    if (context.access === "owner" && context.ownerPersonId !== null) {
      const accounts = yield* connectedProviderAccounts(context.ownerPersonId)
      const names =
        accounts.length === 0
          ? new Map<string, string>()
          : new Map(
              (yield* listActiveDistributionProviderAuthDefinitionsForUser({
                personId: context.ownerPersonId,
              })).map((provider) => [
                provider.id,
                provider.name ?? provider.id,
              ]),
            )
      for (const account of accounts) {
        const offered = names.get(account.providerId)
        const displayName = offered ?? account.providerId
        const accountKind = Option.getOrElse(
          decodeProviderAccountKind(account.credentialType),
          () => "unknown" as const,
        )
        entries.push(
          entry({
            id: `connected_account:provider:${account.providerId}`,
            summary: `Tasks the owner asks for here can use the owner's connected ${displayName} account (${PROVIDER_ACCOUNT_KIND_WORDS[accountKind]}).${offered === undefined ? " This gateway no longer offers that provider, so the account cannot be disconnected here." : ""}`,
            grantedBy: context.owner,
            grantedAt: account.updatedAt ?? account.createdAt,
            change: changeRef({
              allowed: context.access === "owner" && offered !== undefined,
              operationId: "users.me.auth.providers.clear",
              parameters: { providerId: account.providerId },
            }),
            source: {
              record: "provider_account",
              ref: account.providerId,
              revision: null,
            },
            detail: {
              kind: "connected_account",
              displayName,
              accountKind,
              usedBy: "owner_task",
              folder: null,
            },
          }),
        )
      }
    }
    for (const account of yield* spaceFolderAccounts(context.space.id)) {
      const accountKind = Option.getOrElse(
        decodeFolderAccountKind(account.bindingKind),
        () => "unknown" as const,
      )
      entries.push(
        entry({
          id: `connected_account:folder:${account.bindingId}`,
          summary: `Tasks here can use the account connected to ${account.folderDisplayName}.${accountKind === "secret_binding" ? " The owner can point it at a different credential." : ` The owner can revoke ${account.folderDisplayName} from this Space, which ends its use of the account.`}`,
          grantedBy: null,
          grantedAt: account.createdAt,
          change: changeRef({
            allowed: context.access === "owner",
            operationId:
              accountKind === "secret_binding"
                ? "spaceFolders.configureCredentialBinding"
                : "spaceFolders.revoke",
          }),
          source: {
            record: "space_folder_credential_binding",
            ref: account.bindingId,
            revision: String(account.generation),
          },
          detail: {
            kind: "connected_account",
            displayName: account.folderDisplayName,
            accountKind,
            usedBy: "space_folder",
            folder: {
              folderId: account.folderId,
              bindingId: account.bindingId,
              generation: account.generation,
            },
          },
        }),
      )
    }
    return available("accounts", entries)
  })
}

type ResolvedSpace = {
  readonly space: SpacePermissionSpaceRow
  readonly access: Access
}

function resolveSpace(input: {
  readonly viewer: OwnerPrincipalRef
  readonly spaceRef: string
}) {
  return Effect.gen(function* () {
    const candidates = yield* spacesMatchingRef(input.spaceRef)
    const owned = candidates.filter((space) =>
      ownerPrincipalRefsEqual(
        principalOfRow(space.ownerPrincipalKind, space.ownerPrincipalId),
        input.viewer,
      ),
    )
    const ownedMatch =
      owned.find((space) => space.slug === input.spaceRef) ??
      owned.find((space) => space.id === input.spaceRef)
    if (ownedMatch)
      return Option.some<ResolvedSpace>({ space: ownedMatch, access: "owner" })
    const database = yield* SqliteGatewayDatabase
    const roles = new Map<string, Access>()
    if (input.viewer.kind === "context_identity")
      for (const space of candidates) {
        const standing = yield* spaceStanding(database, {
          spaceId: space.id,
          contextIdentityId: input.viewer.contextIdentityId,
        })
        if (standing !== null)
          roles.set(space.id, standing.administers ? "owner" : "member")
      }
    const administered = candidates.find(
      (space) =>
        roles.get(space.id) === "owner" &&
        (space.slug === input.spaceRef || space.id === input.spaceRef),
    )
    if (administered)
      return Option.some<ResolvedSpace>({
        space: administered,
        access: "owner",
      })
    const shared: SpacePermissionSpaceRow[] = candidates.filter((space) =>
      roles.has(space.id),
    )
    const byId = shared.find((space) => space.id === input.spaceRef)
    if (byId)
      return Option.some<ResolvedSpace>({ space: byId, access: "member" })
    if (shared.length > 1)
      return yield* Effect.fail(
        new SpacePermissionsReadError({
          code: "ambiguous",
          message: `More than one shared Space named ${input.spaceRef} is visible to you; ask by the Space's id.`,
        }),
      )
    const [member] = shared
    return member === undefined
      ? Option.none<ResolvedSpace>()
      : Option.some<ResolvedSpace>({ space: member, access: "member" })
  })
}

export function readSpacePermissions(input: {
  readonly viewer: OwnerPrincipalRef
  readonly spaceRef: string
}) {
  return Effect.gen(function* () {
    const resolved = yield* resolveSpace(input)
    if (Option.isNone(resolved))
      return yield* Effect.fail(
        new SpacePermissionsReadError({
          code: "not_found",
          message: `Space ${input.spaceRef} was not found.`,
        }),
      )
    const { space, access } = resolved.value
    const owner = principalOfRow(
      space.ownerPrincipalKind,
      space.ownerPrincipalId,
    )
    const context: ReadContext = {
      space,
      owner,
      ownerPersonId:
        owner.kind === "context_identity" ? owner.contextIdentityId : null,
      viewer: input.viewer,
      access,
      now: new Date(yield* Clock.currentTimeMillis).toISOString(),
    }
    const categories: ReadonlyArray<SpacePermissionCategoryReport> = [
      yield* reportOrUnavailable(
        "execution",
        "The Space's attached places could not be read.",
        executionCategory(context),
      ),
      yield* reportOrUnavailable(
        "members",
        "The Space's members could not be read.",
        membersCategory(context),
      ),
      yield* reportOrUnavailable(
        "processors",
        "The Space's agent runtime and model selection could not be read.",
        processorsCategory(context),
      ),
      yield* reportOrUnavailable(
        "callables",
        "The Space's tool and callable policy could not be read.",
        callablesCategory(context),
      ),
      yield* reportOrUnavailable(
        "accounts",
        "The accounts this Space's Tasks can use could not be read.",
        accountsCategory(context),
      ),
    ]
    const permissions: SpacePermissions = {
      schemaVersion: SPACE_PERMISSIONS_SCHEMA_VERSION,
      space: {
        spaceId: space.id,
        slug: space.slug,
        displayName: space.displayName,
        owner,
      },
      viewer: { principal: input.viewer, access },
      readAt: context.now,
      categories,
    }
    return yield* Schema.decodeUnknownEffect(SpacePermissionsSchema)(
      permissions,
      { onExcessProperty: "error" },
    ).pipe(
      Effect.mapError(
        (cause) =>
          new SpacePermissionsReadError({
            code: "invalid",
            message: "The Space permissions projection is invalid.",
            cause,
          }),
      ),
    )
  })
}
