import {
  type GATEWAY_API_OPERATION_IDS,
  GATEWAY_API_OPERATION_INVENTORY,
} from "@outer/gate/contracts/gateway-api-operation-inventory"

export type ApiPermissionUngrantableClass =
  | "credential_mutation"
  | "pairing"
  | "authority_decision"
  | "person_only_setting"

type InventoryOperationId = (typeof GATEWAY_API_OPERATION_IDS)[number]

const API_PERMISSION_CREDENTIAL_CARRYING_OPERATION_IDS =
  new Set<InventoryOperationId>([
    "apps.computers.change",
    "apps.plugins.settings",
    "apps.providers.connectApiKey",
    "apps.providers.connectToken",
    "apps.providers.reply",
    "gateway.internal.fleet.provisioning.networkCredential",
    "gateway.internal.passwords.answer",
    "gateway.internal.passwords.save",
    "task.webhooks.test",
    "users.create",
    "users.me.computerSetup.password",
    "users.me.plugins.settings.update",
    "users.me.spaces.executionSettings.administrator",
  ])

const API_PERMISSION_AUTHORITY_OPERATION_IDS = new Set<InventoryOperationId>([
  "users.delete",
  "apps.computerSetup.change",
  "apps.computers.offline.set",
  "users.me.computerSetup.change",
  "users.me.spaces.mcpServers.update",
  "users.me.spaces.members.add",
  "users.pause",
  "users.resume",
])

const API_PERMISSION_PERSON_ONLY_OPERATION_IDS = new Set<InventoryOperationId>([
  "apps.dictation.get",
  "apps.images.get",
  "apps.agents.list",
  "apps.agents.change",
  "apps.spaces.sharing.get",
  "apps.spaces.invites.create",
  "apps.spaces.invites.revoke",
  "apps.spaces.members.update",
  "apps.sharedSpaces.list",
  "apps.sharedSpaces.join",
  "apps.sharedSpaces.leave",
  "apps.sharedSpaces.accounts.list",
  "apps.folders.files.list",
  "apps.folders.files.content",
  "apps.folders.files.mutate",
  "apps.folders.mirrors.list",
  "apps.folders.mirrors.inspect",
  "apps.folders.mirrors.bind",
  "apps.folders.mirrors.unbind",
  "apps.folders.mirrors.update",
  "apps.folders.mirrors.sync",
  "apps.folders.setAuthority",
  "apps.folderUploads.step",
  "apps.computerSetup.get",
  "apps.computerStorage.get",
  "apps.computers.continuity",
  "apps.networkOptions.get",
  "apps.networkOptions.change",
  "apps.appProductPlugins.downloads",
  "apps.appProductPlugins.updates",
  "apps.appProductPlugins.rollback",
  "apps.appProductPlugins.updateHistory",
  "apps.appProductPlugins.marketplaces.change",
  "apps.appProductPlugins.marketplaces.refresh",
  "apps.appProductPlugins.editCopy",
  "apps.appProductPlugins.folders.list",
  "apps.appProductPlugins.folders.change",
  "apps.configDrafts.submit",
  "gateway.internal.bots.designate",
  "gateway.internal.bots.undesignate",
  "gateway.internal.collectives.policy.set",
  "gateway.internal.collectives.removeMember",
  "gateway.internal.collectives.setAdmin",
  "gateway.internal.collectives.setGateway",
  "gateway.internal.mounts.set",
  "internal.spaceThread.submitConfigDraft",
  "productPlugins.disable",
  "productPlugins.enable",
  "productPlugins.folders.change",
  "productPlugins.install",
  "productPlugins.marketplaces.change",
  "productPlugins.rollback",
  "productPlugins.uninstall",
  "productPlugins.updates",
  "spaceFolders.attach",
  "spaceFolders.deployResources",
  "spaceFolders.exportTemplate",
  "spaceFolders.planResources",
  "spaceFolders.readResource",
  "spaceFolders.resources",
  "spaceFolders.detach",
  "spaceFolders.listVolumes",
  "spaceFolders.volumes",
  "spaceFolders.files.committed",
  "spaceFolders.files.mutate",
  "spaceFolders.mirrors.bind",
  "spaceFolders.mirrors.inspect",
  "spaceFolders.mirrors.sync",
  "spaceFolders.mirrors.unbind",
  "spaceFolders.mirrors.update",
  "spaceFolders.register",
  "spaceFolders.setAuthority",
  "spaces.retention.deleteSpace",
  "users.me.networkOptions.change",
  "users.me.spaces.contributions.update",
])

const API_PERMISSION_AUTHORITY_FAMILIES: ReadonlySet<string> = new Set([
  "app-task-authorizations",
  "auth-admin",
  "auth-bootstrap",
  "computer",
  "user-credentials",
  "webhook-endpoints",
])

const API_PERMISSION_AUTHORITY_WORDS: ReadonlySet<string> = new Set([
  "accept",
  "accounts",
  "answer",
  "answers",
  "approve",
  "authorization",
  "authorizations",
  "authorize",
  "connection",
  "connections",
  "consent",
  "credential",
  "credentials",
  "decide",
  "decline",
  "delegation",
  "delegations",
  "deny",
  "enroll",
  "enrollment",
  "enrollments",
  "grant",
  "grants",
  "invite",
  "lease",
  "lift",
  "permission",
  "permissions",
  "reject",
  "restrict",
  "review",
  "revocation",
  "revocations",
  "revoke",
  "token",
  "tokens",
])

function operationWords(operation: {
  readonly operationId: string
  readonly path: string
}) {
  return [
    ...operation.operationId.split(/[.\-_]/u),
    ...operation.path.split(/[/\-{}_]/u),
  ].flatMap((part) =>
    part
      .replace(/([a-z])([A-Z])/gu, "$1 $2")
      .toLowerCase()
      .split(" ")
      .filter((word) => word.length > 0),
  )
}

function ungrantableClassOfOperation(
  operation: (typeof GATEWAY_API_OPERATION_INVENTORY)[number],
): ApiPermissionUngrantableClass | undefined {
  if (
    operation.consequenceClass === "credential_mutation" ||
    API_PERMISSION_CREDENTIAL_CARRYING_OPERATION_IDS.has(operation.operationId)
  )
    return "credential_mutation"
  if (API_PERMISSION_PERSON_ONLY_OPERATION_IDS.has(operation.operationId))
    return "person_only_setting"
  const words = operationWords(operation)
  if (words.includes("pair")) return "pairing"
  if (operation.consequenceClass === "read") return undefined
  if (
    API_PERMISSION_AUTHORITY_OPERATION_IDS.has(operation.operationId) ||
    API_PERMISSION_AUTHORITY_FAMILIES.has(operation.family) ||
    words.some((word) => API_PERMISSION_AUTHORITY_WORDS.has(word))
  )
    return "authority_decision"
  return undefined
}

export const API_PERMISSION_UNGRANTABLE_OPERATIONS: ReadonlyMap<
  string,
  ApiPermissionUngrantableClass
> = new Map(
  GATEWAY_API_OPERATION_INVENTORY.flatMap((operation) => {
    const ungrantable = ungrantableClassOfOperation(operation)
    return ungrantable === undefined
      ? []
      : [[operation.operationId, ungrantable] as const]
  }),
)

export function apiPermissionUngrantableClass(
  operationId: string,
): ApiPermissionUngrantableClass | undefined {
  return API_PERMISSION_UNGRANTABLE_OPERATIONS.get(operationId)
}
