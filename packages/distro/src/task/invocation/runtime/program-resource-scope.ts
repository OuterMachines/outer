import { outerPluginAccounts } from "#outer/database/identity-auth-schema"
import {
  permittedProgramFolders,
  type ProgramFolderScope,
  type ProgramFolder,
} from "#outer/execution-host/program-folders"
import { SpaceRulesStore } from "#outer/spaces/space-rules"
import type { DistributionRunnerRpcHandlerContext } from "#outer/task/invocation/runtime/runner-rpc-context"
import { leadDigest } from "@outer/gate/contracts/lead"
import type { SpaceExecutionDefaults } from "@outer/gate/contracts/execution-selection"
import { canonicalJson } from "@outer/utils/canonical-json"
import { and, eq, isNull } from "drizzle-orm"
import { Effect } from "effect"

type Context = DistributionRunnerRpcHandlerContext
export type ProgramAccount = {
  readonly id: string
  readonly provider: string
  readonly implicit: boolean
  readonly alias: string
  readonly address: string
  readonly executionId: string
}
export type ProgramScope = {
  readonly taskId: string
  readonly token: string
  readonly folders: ProgramFolderScope
  readonly accounts: ReadonlyMap<string, string>
  readonly plugins: ReadonlyMap<string, string>
  readonly models: ReadonlySet<string>
  readonly defaults: SpaceExecutionDefaults | undefined
}
export type ProgramScopes = {
  readonly programs: Map<string, ProgramScope>
  readonly calls: Map<string, ProgramAccount>
}
type AccountIdentity = {
  readonly accountId: string
  readonly pluginId: string
  readonly personId: string
  readonly family: string
  readonly kindId: string
  readonly identity: string
  readonly label: string
  readonly scopesJson: string
  readonly providerId: string | null
  readonly isDefault: number
}
export const accountStamp = (row: AccountIdentity) =>
  leadDigest(
    canonicalJson([
      row.personId,
      row.pluginId,
      row.accountId,
      row.providerId,
      row.family,
      row.kindId,
      row.identity,
      row.label,
      row.scopesJson,
      row.isDefault,
    ]),
  )
export function programAccountMetadata(input: Context) {
  return Effect.gen(function* () {
    const db = input.sqliteGatewayDatabase?.db
    if (!db) return []
    const accounts = outerPluginAccounts
    return yield* db
      .select({
        accountId: accounts.accountId,
        pluginId: accounts.pluginId,
        personId: accounts.personId,
        family: accounts.family,
        identity: accounts.identity,
        label: accounts.label,
        kindId: accounts.kindId,
        scopesJson: accounts.scopesJson,
        providerId: accounts.providerId,
        isDefault: accounts.isDefault,
      })
      .from(accounts)
      .where(
        and(
          eq(accounts.personId, input.spaceTenancyPersonId ?? input.personId),
          isNull(accounts.problem),
        ),
      )
      .orderBy(accounts.accountId)
  })
}
export const modelKey = (
  processor: string,
  model: string,
  route: { readonly routeId: string; readonly accessProviderId: string },
) => canonicalJson([processor, model, route.accessProviderId, route.routeId])

function programModelKeys(
  input: Context,
  defaults: SpaceExecutionDefaults | undefined,
) {
  const keys = new Set<string>()
  const add = (
    harness: string,
    model: string,
    route: { readonly routeId: string; readonly accessProviderId: string },
  ) => {
    if (modelAllowed(defaults, harness, route))
      keys.add(modelKey(harness, model, route))
  }
  for (const row of input.spaceRuntimeContext?.internalModelCatalog
    .executionModels ?? []) {
    if (row.availability !== "available" || row.permissionOnly) continue
    const id = row.modelId ?? row.nativeModelId
    if (id) add(row.processorId, id, row.modelRouteRef)
  }
  const own = input.executionCommit?.decision.selection
  if (own)
    add(own.execution.processorId, own.modelId, own.execution.modelRouteRef)
  return keys
}
export function modelAllowed(
  defaults: SpaceExecutionDefaults | undefined,
  harness: string,
  route: { readonly routeId: string; readonly accessProviderId: string },
) {
  if (
    defaults?.processorSelection.mode === "selected" &&
    !defaults.processorSelection.processorIds.includes(harness)
  )
    return false
  const policy = defaults?.modelSelection
  return (
    policy?.mode !== "selected" ||
    policy.modelRouteRefs.some(
      (r) =>
        r.routeId === route.routeId &&
        r.accessProviderId === route.accessProviderId,
    )
  )
}
export function heldProgram(input: Context, executionId: string | undefined) {
  if (!executionId) return undefined
  const scope = input.programScopes?.programs.get(executionId)
  if (!scope || scope.taskId !== input.live?.attempt.taskId) return undefined
  return scope
}
export function bindProgram(
  input: Context,
  request: { readonly executionId: string; readonly frozen?: string },
  live: readonly ProgramFolder[],
) {
  return Effect.gen(function* () {
    const taskId = input.live?.attempt.taskId
    const spaceId = input.space.space.id
    const store = input.programScopes?.programs
    if (!store || !taskId) return undefined
    const view = (scope: ProgramScope) => {
      if (request.frozen !== undefined && scope.token !== request.frozen)
        return undefined
      return {
        scope: scope.token,
        resources: permittedProgramFolders(scope.folders, live),
      }
    }
    const existing = heldProgram(input, request.executionId)
    if (existing) return view(existing)
    const rules = yield* (yield* SpaceRulesStore).current(spaceId)
    const defaults = rules.rules.policies.executionDefaults
    const accounts = new Map(
      (yield* programAccountMetadata(input)).map((row) => [
        row.accountId,
        accountStamp(row),
      ]),
    )
    const plugins = new Map(
      rules.file.plugins.map(
        (plugin) =>
          [
            plugin.id,
            leadDigest(
              canonicalJson([
                plugin.account ?? null,
                plugin.grants?.accounts ?? [],
              ]),
            ),
          ] as const,
      ),
    )
    const models = programModelKeys(input, defaults)
    const folders = new Map(live.map((row) => [row.alias, row]))
    const token = leadDigest(
      canonicalJson([
        "outer.program.resources.v1",
        taskId,
        spaceId,
        input.personId,
        request.executionId,
        [...folders].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
        [...plugins].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
        [...accounts],
        [...models].sort(),
        defaults ?? null,
      ]),
    )
    const scope = {
      token,
      taskId,
      folders,
      accounts,
      plugins,
      models,
      defaults,
    }
    const current = heldProgram(input, request.executionId)
    if (current) return view(current)
    if (request.frozen !== undefined && request.frozen !== token)
      return undefined
    if (store.size >= 128) {
      const first = store.keys().next()
      if (!first.done) store.delete(first.value)
    }
    store.set(request.executionId, scope)
    return view(scope)
  })
}
