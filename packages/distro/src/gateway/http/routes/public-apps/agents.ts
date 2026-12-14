import {
  ACCOUNT_SETTINGS_PATH,
  AccountAgentsSchema,
  type AccountSettingsView,
} from "@outer/gate/contracts/account-settings"
import { AppAgentCommandSchema } from "@outer/gate/contracts/app-management"
import { Effect, Option, Schema } from "effect"
import { declaredHarnessOptions } from "#outer/processor-setup/processor-setup-service"
import { isPersonalDevice } from "#outer/gateway/http/paired-device-operations"
import {
  badRequest,
  forbidden,
  ok,
  readJsonBody,
  refusal,
} from "#outer/gateway/http/responses"
import type {
  GatewayOperationHandlers,
  GatewayRouteInput,
} from "#outer/gateway/http/routes/context"
import {
  refreshSpaceAgents,
  settingsRefusal,
} from "#outer/gateway/http/routes/users/account-settings"
import {
  accountSettingsChange,
  accountSettingsView,
} from "#outer/users/account-settings-view"

const decodeSettings = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json)),
)
const decodeAgents = Schema.decodeUnknownOption(AccountAgentsSchema, {
  onExcessProperty: "error",
})

function agentSettings(view: AccountSettingsView) {
  const json = decodeSettings(
    view.files.find((file) => file.path === ACCOUNT_SETTINGS_PATH)?.content ??
      "{}",
  )
  if (Option.isNone(json)) return undefined
  const agents = decodeAgents(json.value.agents ?? {})
  if (Option.isNone(agents)) return undefined
  return {
    json: json.value,
    snapshot: { versionId: view.versionId, agents: agents.value },
  }
}

function agents(input: GatewayRouteInput, action: "list" | "change") {
  const { auth, request, options } = input
  return Effect.gen(function* () {
    if (!auth || !isPersonalDevice(auth))
      return forbidden(
        request,
        options,
        "Agents require an approved personal device.",
      )
    const personId = auth.personId
    const view = yield* accountSettingsView({ personId })
    const settings = agentSettings(view)
    const unreadable = () =>
      badRequest(
        request,
        options,
        "Your agents could not be read. Check the account settings on your computer.",
      )
    if (!settings) return unreadable()
    if (action === "list")
      return ok(request, options, {
        ...settings.snapshot,
        harnessOptions: Object.fromEntries(
          yield* declaredHarnessOptions(personId),
        ),
      })
    const command = Schema.decodeUnknownOption(AppAgentCommandSchema, {
      onExcessProperty: "error",
    })(yield* readJsonBody(request))
    if (Option.isNone(command))
      return badRequest(request, options, "Check the agent name and settings.")
    const { versionId, agentId, agent } = command.value
    if (view.versionId !== versionId)
      return refusal(request, options, {
        status: 409,
        code: "account_settings_changed",
        message: "Account settings changed. Refresh your agents before saving.",
      })
    const { [agentId]: old, ...others } = settings.snapshot.agents
    if (agent === null && !old)
      return badRequest(request, options, "This agent no longer exists.")
    const next =
      agent === null
        ? others
        : { ...settings.snapshot.agents, [agentId]: agent }
    const result = yield* accountSettingsChange({
      personId,
      author: { kind: "person" },
      baseVersionId: versionId ?? undefined,
      files: [
        {
          path: ACCOUNT_SETTINGS_PATH,
          content: `${JSON.stringify({ ...settings.json, agents: next }, null, 2)}\n`,
        },
      ],
    })
    if (result.refused.length)
      return badRequest(
        request,
        options,
        result.refused.map((item) => item.message).join(" "),
      )
    if (result.applied) yield* refreshSpaceAgents(personId)
    const saved = agentSettings(result.view)
    return saved ? ok(request, options, saved.snapshot) : unreadable()
  }).pipe(
    Effect.catchTag("AccountSettingsError", (error) =>
      Effect.succeed(settingsRefusal(input, error)),
    ),
  )
}

export const publicAppAgentOperations = {
  "apps.agents.list": (input) => agents(input, "list"),
  "apps.agents.change": (input) => agents(input, "change"),
} satisfies GatewayOperationHandlers
