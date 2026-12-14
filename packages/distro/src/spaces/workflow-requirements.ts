import { mcpInventoryRevision } from "#outer/apps/mcp-runtime"
import { parseOuterAddress } from "@outer/gate/contracts/addresses"
import { personRef } from "@outer/gate/contracts/context-identity"
import {
  McpService,
  SpaceProjectionService,
  UsersAuthService,
} from "@outer/gate"
import { withinMcpListingDeadline } from "#outer/task/invocation/runtime/sandbox-mcp-run-fields"
import {
  InstalledWorkflowRequirementsSchema,
  workflowTemplateVersion,
  type SpaceResourceView,
  type SpaceTemplate,
} from "@outer/gate/contracts/space-resources"
import {
  SAVED_PROGRAMS_DIRECTORY,
  isSavedProgram,
} from "@outer/gate/contracts/task-execution"
import {
  flattenTaskCreateTrees,
  type TaskCreateNode,
} from "@outer/gate/contracts/task-graph"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { SqliteTransactionContext } from "#outer/database/sqlite-transaction"
import { canonicalJson } from "@outer/utils/canonical-json"
import { Context, Effect, Schema, Option, Result } from "effect"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"
import { LeadClients } from "#outer/lead/lead-client"
import { spaceOperationContextForPerson } from "#outer/spaces/operation-context"
import {
  resourceRevision,
  resourceView,
} from "#outer/spaces/resource-authority"
import { resourceFailure } from "#outer/spaces/resource-failure"
import { LoadedPlugins } from "#outer/plugins/loaded-plugins-service"
import { spaceProjectionRevision } from "#outer/spaces/services/space-projection-cache"
import { SpaceRulesStore, type SpaceRulesView } from "#outer/spaces/space-rules"

type Requirement = (typeof InstalledWorkflowRequirementsSchema.Type)[number]
type Workflow = SpaceTemplate["workflows"][number]

export const decodeInstalled = Schema.decodeUnknownEffect(
  InstalledWorkflowRequirementsSchema,
  { onExcessProperty: "error" },
)
const stale = () =>
  resourceFailure(
    "stale_revision",
    "The saved workflow, its permissions or a required Folder changed. Review the template in this Space before running it.",
  )
export function installedRequirements(current: SpaceRulesView) {
  return decodeInstalled(
    "workflowRequirements" in current.file
      ? current.file.workflowRequirements
      : [],
  ).pipe(Effect.mapError(stale))
}

export function matchesFolder(
  requirement: SpaceTemplate["folders"][number],
  bindings: SpaceResourceView["bindings"],
) {
  const item = bindings.find((binding) => binding.alias === requirement.alias)
  return (
    !!item &&
    item.mode === requirement.mode &&
    item.actions.includes("read") &&
    (requirement.access === "read" || item.actions.includes("stage")) &&
    (!requirement.merge || item.actions.includes("merge")) &&
    (!requirement.publish || item.actions.includes("publish"))
  )
}

export function installedBindingDigest(
  folders: Requirement["folders"],
  bindings: SpaceResourceView["bindings"],
) {
  return resourceRevision({
    domain: "outer.installed-workflow-folders.v1",
    folders: folders.map((requirement) => ({
      requirement,
      resource:
        bindings.find((item) => item.alias === requirement.alias)?.stamp
          .resource ?? null,
    })),
  })
}

export function installedBindingsMatch(
  held: Requirement,
  bindings: SpaceResourceView["bindings"],
) {
  return (
    canonicalJson(held.folders.map((folder) => folder.alias)) ===
      canonicalJson(held.definition.folders) &&
    held.folders.every((required) => matchesFolder(required, bindings)) &&
    held.bindingDigest === installedBindingDigest(held.folders, bindings)
  )
}

export function portableWorkflow(
  requirement: Requirement["definition"],
  modules: {
    readonly entry: string
    readonly files: Readonly<Record<string, string>>
  },
) {
  const root = "folder/" + SAVED_PROGRAMS_DIRECTORY + "/"
  const source = modules.files[modules.entry]
  if (!source) return undefined
  const helpers: Workflow["helpers"][number][] = []
  for (const path of Object.keys(modules.files).sort()) {
    if (path === modules.entry) continue
    if (!path.startsWith(root)) return undefined
    helpers.push({
      path: path.slice(root.length),
      source: modules.files[path]!,
    })
  }
  const body = { ...requirement, source, helpers }
  return { ...body, version: workflowTemplateVersion(body) }
}

export function missingOperations(
  personId: string,
  slug: string,
  operations: NonNullable<Workflow["operations"]>,
) {
  return Effect.gen(function* () {
    if (!operations.length) return []
    const projection = yield* Effect.serviceOption(SpaceProjectionService)
    if (Option.isNone(projection)) return yield* Effect.fail(stale())
    const { callableInventory } = yield* projection.value
      .capabilities(spaceOperationContextForPerson(personId), slug)
      .pipe(Effect.mapError(stale))
    const allowed = new Set<string>()
    for (const tool of callableInventory.entries) {
      if (
        !tool.available ||
        !tool.effective ||
        !tool.advertised ||
        tool.exposure === "off"
      )
        continue
      const { group, sourceId, revision } = tool.source
      if (group !== "package" && group !== "mcp") continue
      const origin = callableInventory.sources.find(
        (record) =>
          record.source.group === group &&
          record.source.sourceId === sourceId &&
          record.source.revision === revision,
      )
      const pluginId = origin?.metadata.packageId
      if (!pluginId || origin.activation.status !== "active") continue
      const parsed = parseOuterAddress(tool.address)
      if (Result.isSuccess(parsed)) {
        const { identity, space, resource } = parsed.success
        if (
          (identity === personId || identity === "local") &&
          space === slug &&
          resource.kind === "callables"
        )
          allowed.add(pluginId + "\0" + resource.name)
      } else if (group === "package")
        allowed.add(pluginId + "\0" + tool.address)
    }
    return operations.filter(
      (op) => !allowed.has(op.pluginId + "\0" + op.address),
    )
  })
}

const PreparedWorkflowOperations = Context.Reference<Set<string> | undefined>(
  "@outer/distro/PreparedWorkflowOperations",
  {
    defaultValue: () => undefined,
  },
)

export function withWorkflowOperationChecks<A, E, R>(
  commit: Effect.Effect<A, E, R>,
) {
  return Effect.flatMap(PreparedWorkflowOperations, (prepared) =>
    prepared
      ? commit
      : Effect.provideService(
          commit,
          PreparedWorkflowOperations,
          new Set<string>(),
        ),
  )
}

export function savedWorkflowNames(
  trees: readonly TaskCreateNode[] | undefined,
) {
  return new Set(
    flattenTaskCreateTrees(trees ?? []).flatMap(({ node }) =>
      isSavedProgram(node.executor) && node.executor.plugin === undefined
        ? [node.executor.saved]
        : [],
    ),
  )
}

function operationRevision(personId: string, current: SpaceRulesView) {
  return Effect.gen(function* () {
    const plugins = yield* Effect.serviceOption(LoadedPlugins)
    if (Option.isNone(plugins)) return yield* Effect.fail(stale())
    return resourceRevision({
      personId,
      spaceId: current.spaceId,
      slug: current.spaceSlug,
      pin: current.pin,
      projection: spaceProjectionRevision(current.spaceId),
      mcp: yield* mcpInventoryRevision(personId, current.spaceId),
      plugins: (yield* plugins.value.latest).key,
    })
  })
}

function prepareOperations(
  personId: string,
  current: SpaceRulesView,
  required: readonly Requirement[],
) {
  return Effect.gen(function* () {
    const operations = required.flatMap(
      (item) => item.definition.operations ?? [],
    )
    const inspect = Effect.gen(function* () {
      const revision = yield* operationRevision(personId, current)
      const missing = new Set(
        yield* missingOperations(personId, current.spaceSlug, operations),
      )
      return { revision, missing }
    })
    let { revision, missing } = yield* inspect
    if (missing.size) {
      const mcp = yield* Effect.serviceOption(McpService)
      const auth = yield* Effect.serviceOption(UsersAuthService)
      if (
        Option.isSome(mcp) &&
        Option.isSome(auth) &&
        (yield* auth.value.currentPersonId()) === personId
      ) {
        yield* withinMcpListingDeadline(
          mcp.value.capabilities({
            spaceSlug: current.spaceSlug,
            waitForAppProviders: false,
          }),
          () => Effect.fail(stale()),
        )
        const ready = yield* inspect
        revision = ready.revision
        missing = ready.missing
      }
    }
    return new Set(
      required
        .filter(
          (item) => !item.definition.operations?.some((op) => missing.has(op)),
        )
        .map((item) => operationKey(revision, item.version)),
    )
  })
}

function operationKey(revision: string, version: string) {
  return revision + "/" + version
}

export function withPreparedWorkflowOperations(
  personId: string,
  spaceId: string,
  saved: ReadonlySet<string>,
) {
  const prepare = Effect.gen(function* () {
    if (Option.isSome(yield* SqliteTransactionContext))
      return yield* PreparedWorkflowOperations
    const store = yield* Effect.serviceOption(SpaceRulesStore)
    if (Option.isNone(store)) return undefined
    const current = yield* store.value.current(spaceId)
    const required = (yield* installedRequirements(current)).filter(
      (item) =>
        saved.has(item.definition.saved) && item.definition.operations?.length,
    )
    if (!required.length) return undefined
    return yield* prepareOperations(personId, current, required)
  })
  return <A, E, R>(commit: Effect.Effect<A, E, R>) =>
    saved.size
      ? Effect.provideServiceEffect(
          commit,
          PreparedWorkflowOperations,
          prepare.pipe(Effect.orElseSucceed(() => undefined)),
        )
      : commit
}

export function checkInstalledWorkflow(input: {
  readonly current: SpaceRulesView
  readonly personId: string
  readonly saved: string
  readonly modules: Parameters<typeof portableWorkflow>[1] | undefined
}) {
  return Effect.gen(function* () {
    const { current, personId, saved, modules } = input
    if (!("workflowRequirements" in current.file)) return yield* Effect.void
    const held = (yield* installedRequirements(current)).find(
      (item) => item.definition.saved === saved,
    )
    if (!held) return yield* Effect.void
    if (
      !modules ||
      portableWorkflow(held.definition, modules)?.version !== held.version
    )
      return yield* Effect.fail(stale())
    if (held.definition.operations?.length) {
      const prepared = yield* PreparedWorkflowOperations
      const confirmed =
        prepared?.size &&
        prepared.has(
          operationKey(
            yield* operationRevision(personId, current),
            held.version,
          ),
        )
      if (!confirmed) {
        if (Option.isSome(yield* SqliteTransactionContext))
          return yield* Effect.fail(stale())
        const checks = yield* prepareOperations(personId, current, [held])
        if (!checks.size) return yield* Effect.fail(stale())
        for (const check of checks) prepared?.add(check)
      }
    }
    if (!held.folders.length && !held.definition.folders.length)
      return yield* Effect.void
    const db = yield* Effect.serviceOption(SqliteGatewayDatabase)
    const clients = yield* Effect.serviceOption(LeadClients)
    const pairings = yield* Effect.serviceOption(OuterComputerPairingRepository)
    if (Option.isNone(db) || Option.isNone(clients) || Option.isNone(pairings))
      return yield* Effect.fail(stale())
    const latest = yield* resourceView(
      personRef(personId),
      current.spaceId,
    ).pipe(
      Effect.provideService(SqliteGatewayDatabase, db.value),
      Effect.provideService(LeadClients, clients.value),
      Effect.provideService(OuterComputerPairingRepository, pairings.value),
    )
    if (
      latest.revision !== current.revision.versionId ||
      !installedBindingsMatch(held, latest.bindings)
    )
      return yield* Effect.fail(stale())
    return yield* Effect.void
  })
}
