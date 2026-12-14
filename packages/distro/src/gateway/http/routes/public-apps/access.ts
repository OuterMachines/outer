import {
  OFFLINE_ACCESS_DEVICE_SCOPES,
  SPACE_SHARING_DEVICE_SCOPES,
} from "@outer/gate/contracts/app-management"
import type { AppScope } from "@outer/gate"
import { classifyFleetVirtualEndpointRoute } from "@outer/gate/contracts/fleet-app-route"
import type { GatewayRouteContext } from "#outer/gateway/http/routes/context"

type AppOperationScopeRule =
  | { readonly kind: "open" }
  | { readonly kind: "closed" }
  | { readonly kind: "all"; readonly scopes: ReadonlyArray<AppScope> }
  | { readonly kind: "any"; readonly scopes: ReadonlyArray<AppScope> }

const open: AppOperationScopeRule = { kind: "open" }
const closed: AppOperationScopeRule = { kind: "closed" }
const all = (...scopes: ReadonlyArray<AppScope>): AppOperationScopeRule => ({
  kind: "all",
  scopes,
})
const any = (...scopes: ReadonlyArray<AppScope>): AppOperationScopeRule => ({
  kind: "any",
  scopes,
})

export const APP_OPERATION_SCOPES = {
  "apps.pair.create": closed,
  "apps.fleet-session.exchange": closed,
  "apps.socket.stream": closed,
  "apps.passwords.save": all("secrets.manage"),
  "apps.devices.list": all("devices.manage"),
  "apps.devices.signIns": all("devices.manage"),
  "apps.devices.revokeClient": all("devices.manage"),
  "apps.devices.revokeSignIn": all("devices.manage"),
  "apps.devicePairings.create": all("devices.manage"),
  "apps.devicePairings.get": all("devices.manage"),
  "apps.spaces.retention": all("spaces.delete"),
  "apps.spaces.deletionPreview": all("spaces.delete"),
  "apps.spaces.delete": all("spaces.delete"),
  "apps.plugins.list": all("product-plugins.read"),
  "apps.plugins.space.get": all("product-plugins.read"),
  "apps.plugins.settings": all("product-plugins.manage"),
  "apps.plugins.setup": all("product-plugins.manage"),
  "apps.plugins.pair": all("product-plugins.manage"),
  "apps.plugins.accounts.change": all("product-plugins.manage"),
  "apps.usage.get": all("user.read"),
  "apps.appPlaces.space": all("spaces.read"),
  "apps.dictation.get": all("providers.read", "spaces.read"),
  "apps.images.get": all("providers.read", "spaces.read"),
  "apps.agents.list": all("providers.read", "spaces.read"),
  "apps.agents.change": all(
    "providers.read",
    "providers.manage",
    "spaces.read",
    "spaces.update",
  ),
  "apps.providers.list": all("providers.read"),
  "apps.providers.connectApiKey": all("providers.manage"),
  "apps.providers.connectToken": all("providers.manage"),
  "apps.providers.disconnect": all("providers.manage"),
  "apps.providers.authorize": all("providers.manage"),
  "apps.providers.reply": all("providers.manage"),
  "apps.providers.cancel": all("providers.manage"),
  "apps.spaces.profile.update": all("spaces.update"),
  "apps.spaces.executionSettings.update": all("spaces.update"),
  "apps.spaces.executionSettings": all("spaces.read"),
  "apps.spaces.placeTokens.list": all("spaces.read"),
  "apps.spaces.placeTokens.create": all("spaces.update"),
  "apps.spaces.placeTokens.revoke": all("spaces.update"),
  "apps.spaces.joinedPlaces.list": all("spaces.read"),
  "apps.spaces.joinedPlaces.release": all("spaces.update"),
  "apps.spaces.tasks": all("spaces.read", "tasks.read"),
  "apps.spaces.folders": all("spaces.read", "folders.read"),
  "apps.folders.files.list": all("folders.read"),
  "apps.folders.files.content": all("folders.read"),
  "apps.folders.files.mutate": all("folders.read", "folders.manage"),
  "apps.folders.mirrors.list": all("folders.read", "computers.read"),
  "apps.folders.mirrors.inspect": all(
    "folders.read",
    "folders.manage",
    "computers.read",
  ),
  "apps.folders.mirrors.bind": all(
    "folders.read",
    "folders.manage",
    "computers.read",
  ),
  "apps.folders.mirrors.unbind": all(
    "folders.read",
    "folders.manage",
    "computers.read",
  ),
  "apps.folders.mirrors.update": all(
    "folders.read",
    "folders.manage",
    "computers.read",
  ),
  "apps.folders.mirrors.sync": all(
    "folders.read",
    "folders.manage",
    "computers.read",
  ),
  "apps.folders.setAuthority": all(
    "folders.read",
    "folders.manage",
    "computers.read",
  ),
  "apps.folderUploads.step": all(
    "folders.read",
    "folders.manage",
    "uploads.write",
  ),
  "apps.computerSetup.get": all("computers.read"),
  "apps.computerSetup.change": all("computers.read", "computers.manage"),
  "apps.computerStorage.get": all("computers.read"),
  "apps.networkOptions.get": all("computers.read"),
  "apps.networkOptions.change": all("computers.read", "computers.manage"),
  "apps.appProductPlugins.downloads": all(
    "product-plugins.read",
    "product-plugins.manage",
  ),
  "apps.appProductPlugins.updates": all(
    "product-plugins.read",
    "product-plugins.manage",
  ),
  "apps.appProductPlugins.rollback": all(
    "product-plugins.read",
    "product-plugins.manage",
  ),
  "apps.appProductPlugins.updateHistory": all(
    "product-plugins.read",
    "product-plugins.manage",
  ),
  "apps.appProductPlugins.marketplaces.change": all(
    "product-plugins.read",
    "product-plugins.manage",
  ),
  "apps.appProductPlugins.marketplaces.refresh": all(
    "product-plugins.read",
    "product-plugins.manage",
  ),
  "apps.appProductPlugins.editCopy": all(
    "product-plugins.read",
    "product-plugins.manage",
    "folders.manage",
  ),
  "apps.appProductPlugins.folders.list": all("product-plugins.read"),
  "apps.appProductPlugins.folders.change": all(
    "product-plugins.read",
    "product-plugins.manage",
    "folders.manage",
  ),
  "apps.folders.list": all("folders.read"),
  "apps.folders.change": all("folders.manage"),
  "apps.folders.create": all("folders.manage"),
  "apps.configDrafts.submit": all("interactions.reply"),
  "apps.computers.list": all("computers.read"),
  "apps.computers.continuity": all(
    "computers.read",
    "spaces.read",
    "folders.read",
    "task.read",
  ),
  "apps.computers.offline.set": all(...OFFLINE_ACCESS_DEVICE_SCOPES),
  "apps.computers.change": all("computers.manage"),
  "apps.servedPorts.resolve": all("tasks.read"),
  "apps.spaces.documents": all("spaces.read"),
  "apps.spaces.documentAsset": all("spaces.read"),
  "apps.spaces.conversation": all("spaces.read", "tasks.read"),
  "apps.appTask.react": all("intent.submit"),
  "apps.connection.current": open,
  "apps.connection.revoke": open,
  "apps.user.current": all("user.read"),
  "apps.runtime.ready": all("runtime.ready"),
  "apps.runtime.lease": any(
    "sessions.read",
    "sessions.update",
    "turns.submit",
    "turns.abort",
    "uploads.write",
    "runs.read",
    "interactions.read",
    "interactions.reply",
  ),
  "apps.appIntake.submit": all("intent.submit"),
  "apps.appUploads.start": all("uploads.write"),
  "apps.appUploads.append": all("uploads.write"),
  "apps.appUploads.complete": all("uploads.write"),
  "apps.appUploads.cancel": all("uploads.write"),
  "apps.appTask.authorizations": all("tasks.read", "interactions.read"),
  "apps.appTask.snapshot": all("tasks.read"),
  "apps.appTask.command": all("tasks.manage"),
  "apps.appCalls.media": all("task.read", "tasks.manage", "intent.submit"),
  "apps.appTask.transcript": all("task.read"),
  "apps.appTask.get": all("task.read"),
  "apps.appMessageFile.content": all("task.read"),
  "apps.appEvidence.list": all("evidence.read"),
  "apps.appEvidence.inspect": all("evidence.read"),
  "apps.appEvidence.content": all("evidence.read"),
  "apps.pairedComposer.query": all("composer.query"),
  "apps.appProductPlugins.list": all("product-plugins.read"),
  "apps.appProductPlugins.install": all("product-plugins.manage"),
  "apps.appProductPlugins.uninstall": all("product-plugins.manage"),
  "apps.appProductPlugins.enable": all("product-plugins.manage"),
  "apps.appProductPlugins.disable": all("product-plugins.manage"),
  "apps.events.create": all("events.submit"),
  "apps.events.stream.deprecated": open,
  "apps.spaces.sharing.get": all("spaces.read", ...SPACE_SHARING_DEVICE_SCOPES),
  "apps.spaces.invites.create": all(
    "spaces.read",
    ...SPACE_SHARING_DEVICE_SCOPES,
  ),
  "apps.spaces.invites.revoke": all(
    "spaces.read",
    ...SPACE_SHARING_DEVICE_SCOPES,
  ),
  "apps.spaces.members.update": all(
    "spaces.read",
    ...SPACE_SHARING_DEVICE_SCOPES,
  ),
  "apps.sharedSpaces.list": all("spaces.read", ...SPACE_SHARING_DEVICE_SCOPES),
  "apps.sharedSpaces.join": all("spaces.read", ...SPACE_SHARING_DEVICE_SCOPES),
  "apps.sharedSpaces.leave": all("spaces.read", ...SPACE_SHARING_DEVICE_SCOPES),
  "apps.sharedSpaces.accounts.list": all(
    "spaces.read",
    ...SPACE_SHARING_DEVICE_SCOPES,
  ),
  "apps.spaces.list": all("spaces.read"),
  "apps.spaces.create": all("spaces.create"),
  "apps.spaces.make": all("spaces.create"),
  "apps.spaces.rules.update": all("spaces.update"),
  "apps.pluginsRuntime.react": all("plugins.assets.read"),
  "apps.pluginsRuntime.reactJsxRuntime": all("plugins.assets.read"),
  "apps.pluginsRuntime.pluginUiHighlight": all("plugins.assets.read"),
} satisfies Readonly<Record<string, AppOperationScopeRule>>

const scopeRules = new Map<string, AppOperationScopeRule>(
  Object.entries(APP_OPERATION_SCOPES),
)

function scopeHeld(scopes: ReadonlyArray<string> | undefined, scope: string) {
  return scopes?.includes(scope) ?? false
}

export function appOperationAllowed(
  operationId: string,
  scopes: ReadonlyArray<string> | undefined,
): boolean {
  const rule = scopeRules.get(operationId)
  if (rule === undefined) return false
  switch (rule.kind) {
    case "open":
      return true
    case "closed":
      return false
    case "all":
      return rule.scopes.every((scope) => scopeHeld(scopes, scope))
    case "any":
      return rule.scopes.some((scope) => scopeHeld(scopes, scope))
  }
  return rule satisfies never
}

export function requiredAppRouteAllowed(
  context: Pick<GatewayRouteContext, "pathname" | "request" | "auth">,
): boolean {
  const matched = classifyFleetVirtualEndpointRoute(
    context.request.method,
    context.pathname,
  )
  return matched === undefined
    ? false
    : appOperationAllowed(
        matched.productionRoute.operationId,
        context.auth?.appScopes,
      )
}
