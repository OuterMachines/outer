import type { RunnerHostCallableInvokePayload } from "@outer/services/sandbox/runner"
import { pluginServerClaims } from "#outer/mcp/plugin-server-claims"
import { pluginRemoteMcpServerRecords } from "#outer/mcp/server-records"
import { spacePluginAccount } from "#outer/plugins/plugin-accounts"
import { SpaceRulesStore } from "#outer/spaces/space-rules"
import { withdrawnProgramTools } from "#outer/task/invocation/runtime/runner-program-catalog"
import {
  accountStamp,
  heldProgram,
  programAccountMetadata,
  type ProgramAccount,
} from "#outer/task/invocation/runtime/program-resource-scope"
import type { DistributionRunnerRpcHandlerContext } from "#outer/task/invocation/runtime/runner-rpc-context"
import { leadDigest } from "@outer/gate/contracts/lead"
import { canonicalJson } from "@outer/utils/canonical-json"
import { Effect, Schema } from "effect"

const explicit = Schema.is(
  Schema.Struct({
    properties: Schema.Struct({
      accountId: Schema.Struct({ type: Schema.Literal("string") }),
    }),
  }),
)
const implicit = Schema.is(
  Schema.Struct({
    type: Schema.Literal("object"),
    properties: Schema.Record(Schema.String, Schema.Unknown),
  }),
)
type Context = DistributionRunnerRpcHandlerContext
type Asked = Pick<ProgramAccount, "executionId" | "alias" | "address">
const denied = () =>
  new Error("The selected account is unavailable to this Task and provider.")
export function programModelAccount(
  context: Context,
  executionId: string,
  alias: string,
) {
  return Effect.gen(function* () {
    const held = heldProgram(context, executionId)
    if (!held) return yield* Effect.fail(denied())
    const rows = (yield* programAccountMetadata(context)).filter(
      (row) =>
        row.providerId !== null &&
        (row.accountId === alias ||
          row.label === alias ||
          row.identity === alias),
    )
    const [row] = rows
    if (
      !row ||
      rows.length !== 1 ||
      held.accounts.get(row.accountId) !== accountStamp(row)
    )
      return yield* Effect.fail(denied())
    return row.accountId
  })
}
function providerAccount(context: Context, asked: Asked) {
  return Effect.gen(function* () {
    const held = heldProgram(context, asked.executionId)
    const taskId = context.live?.attempt.taskId
    const spaceId = context.space.space.id
    const callable = context.committedPublishedCallables?.find(
      (item) => item.address === asked.address,
    )
    if (!held || !taskId || !callable) return yield* Effect.fail(denied())
    const sources = context.pluginRuntimeSources ?? []
    const publisher = callable.provenance.publisher
    const server =
      publisher.kind === "dynamic_source" &&
      publisher.sourceKind === "mcp_server"
        ? publisher.sourceId
        : undefined
    const rules = yield* (yield* SpaceRulesStore).current(spaceId)
    const provider = server
      ? pluginServerClaims(sources, spaceId, rules.file.plugins).get(
          server.trim().toLowerCase(),
        )
      : publisher.kind === "bundle"
        ? publisher.bundleId
        : undefined
    const pin = rules.file.plugins.find((plugin) => plugin.id === provider)
    if (
      !provider ||
      !pin ||
      held.plugins.get(provider) !==
        leadDigest(
          canonicalJson([pin.account ?? null, pin.grants?.accounts ?? []]),
        )
    )
      return yield* Effect.fail(denied())
    const schema = callable.inputSchema
    const fillId = explicit(schema)
    if (!fillId) {
      if (
        !server ||
        !implicit(schema) ||
        "accountId" in schema.properties ||
        "account" in schema.properties
      )
        return yield* Effect.fail(denied())
      const matches = pluginRemoteMcpServerRecords({
        sources,
        spaceId,
        personId: context.personId,
      }).filter(
        (row) => row.serverId === server && row.accountPluginId === provider,
      )
      if (matches.length !== 1) return yield* Effect.fail(denied())
    }
    const unavailable = yield* withdrawnProgramTools(context, taskId)
    if (unavailable.includes(callable.address))
      return yield* Effect.fail(denied())
    const selected = yield* spacePluginAccount({
      spaceId,
      pluginId: provider,
      name: provider,
    })
    const row = selected.account
    if (
      !row ||
      selected.reason ||
      row.personId !== selected.ownerId ||
      held.accounts.get(row.accountId) !== accountStamp(row) ||
      (asked.alias !== row.accountId &&
        asked.alias !== row.identity &&
        asked.alias !== row.label)
    )
      return yield* Effect.fail(denied())
    return { ...asked, id: row.accountId, provider, implicit: !fillId }
  }).pipe(Effect.mapError(denied))
}
export function selectProgramAccount(
  context: Context,
  callId: string,
  asked: Asked,
) {
  return Effect.gen(function* () {
    const calls = context.programScopes?.calls
    if (!calls) return yield* Effect.fail(denied())
    const picked = yield* providerAccount(context, asked)
    const previous = calls.get(callId)
    if (previous && canonicalJson(previous) !== canonicalJson(picked))
      return yield* Effect.fail(denied())
    if (!previous && calls.size >= 1024) return yield* Effect.fail(denied())
    calls.set(callId, picked)
    if (picked.implicit)
      return { ok: true as const, kind: "selected_space_account" as const }
    return { ok: true as const, accountId: picked.id }
  })
}
export function recheckProgramAccount(
  context: Context,
  pick: ProgramAccount,
  address: string,
  args: RunnerHostCallableInvokePayload["arguments"],
) {
  return Effect.gen(function* () {
    if (
      address !== pick.address ||
      "account" in args ||
      (pick.implicit ? "accountId" in args : args.accountId !== pick.id)
    )
      return yield* Effect.fail(denied())
    const checked = yield* providerAccount(context, pick)
    if (
      checked.id !== pick.id ||
      checked.provider !== pick.provider ||
      checked.implicit !== pick.implicit
    )
      return yield* Effect.fail(denied())
    return yield* Effect.void
  })
}
