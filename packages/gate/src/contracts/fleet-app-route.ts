import { Data, Effect, Schema } from "effect"

const HttpMethodSchema = Schema.Literals(["GET", "POST", "PATCH"])
export const FLEET_VIRTUAL_ENDPOINT_ROUTE_CLASSES = [
  "entry_local",
  "seat_mutation",
  "projection_read",
] as const
const RouteClassSchema = Schema.Literals(FLEET_VIRTUAL_ENDPOINT_ROUTE_CLASSES)
const PrincipalModeSchema = Schema.Literals([
  "unauthenticated_pairing",
  "fleet_device",
  "gateway_managed_app",
])
const ResolverSchema = Schema.Literals([
  "none",
  "entry_computer",
  "current_seat",
  "local_projection",
])
const OfflineBehaviorSchema = Schema.Literals([
  "online_only",
  "entry_local_only",
  "refuse_when_seat_unavailable",
  "frontier_marked_or_refuse",
  "relay_queue_after_target_resolution",
])
const IdempotencyLawSchema = Schema.Literals([
  "not_applicable",
  "request_identity",
  "seat_revision_cas",
  "stable_effect_once",
])
const StreamLawSchema = Schema.Literals([
  "none",
  "entry_local_runtime_lease",
  "removed_endpoint",
])

export const FleetVirtualEndpointProductionRouteSchema = Schema.Struct({
  operationId: Schema.NonEmptyString,
  method: HttpMethodSchema,
  pathTemplate: Schema.NonEmptyString,
  documentedInOpenApi: Schema.Boolean,
})

export const FleetVirtualEndpointRouteClassificationSchema = Schema.Struct({
  operationId: Schema.NonEmptyString,
  routeClass: RouteClassSchema,
  resolver: ResolverSchema,
  authority: Schema.NonEmptyString,
  principalModes: Schema.Array(PrincipalModeSchema),
  offlineBehavior: OfflineBehaviorSchema,
  idempotencyLaw: IdempotencyLawSchema,
  responseLaw: Schema.NonEmptyString,
  streamLaw: StreamLawSchema,
  semanticOwner: Schema.NonEmptyString,
})

export type FleetVirtualEndpointProductionRoute = Schema.Schema.Type<
  typeof FleetVirtualEndpointProductionRouteSchema
>
export type FleetVirtualEndpointRouteClassification = Schema.Schema.Type<
  typeof FleetVirtualEndpointRouteClassificationSchema
>

const route = (
  operationId: string,
  method: FleetVirtualEndpointProductionRoute["method"],
  pathTemplate: string,
  documentedInOpenApi = true,
): FleetVirtualEndpointProductionRoute => ({
  operationId,
  method,
  pathTemplate,
  documentedInOpenApi,
})

export const FLEET_VIRTUAL_ENDPOINT_PRODUCTION_ROUTES = [
  route("apps.folders.create", "POST", "/gateway/v1/apps/folders/create"),
  route("apps.devices.list", "GET", "/gateway/v1/apps/devices"),
  route("apps.devices.signIns", "GET", "/gateway/v1/apps/devices/sign-ins"),
  route(
    "apps.devices.revokeClient",
    "POST",
    "/gateway/v1/apps/devices/clients/{id}/revoke",
  ),
  route(
    "apps.devices.revokeSignIn",
    "POST",
    "/gateway/v1/apps/devices/sign-ins/{id}/revoke",
  ),

  route("apps.passwords.save", "POST", "/gateway/v1/apps/passwords"),
  route(
    "apps.devicePairings.create",
    "POST",
    "/gateway/v1/apps/device-pairings",
  ),
  route(
    "apps.devicePairings.get",
    "GET",
    "/gateway/v1/apps/device-pairings/{pairingId}",
  ),
  route(
    "apps.spaces.retention",
    "GET",
    "/gateway/v1/apps/spaces/{slug}/retention",
  ),
  route(
    "apps.spaces.deletionPreview",
    "POST",
    "/gateway/v1/apps/spaces/{slug}/retention/deletion-preview",
  ),
  route(
    "apps.spaces.delete",
    "POST",
    "/gateway/v1/apps/spaces/{slug}/retention/delete-space",
  ),
  route("apps.plugins.list", "GET", "/gateway/v1/apps/plugins"),
  route(
    "apps.plugins.space.get",
    "GET",
    "/gateway/v1/apps/plugins/spaces/{spaceSlug}",
  ),
  route(
    "apps.plugins.settings",
    "POST",
    "/gateway/v1/apps/plugins/{pluginId}/settings",
  ),
  route(
    "apps.plugins.setup",
    "POST",
    "/gateway/v1/apps/plugins/{pluginId}/setup",
  ),
  route(
    "apps.plugins.pair",
    "POST",
    "/gateway/v1/apps/plugins/{pluginId}/pair",
  ),
  route(
    "apps.plugins.accounts.change",
    "POST",
    "/gateway/v1/apps/plugins/{pluginId}/accounts",
  ),
  route("apps.usage.get", "GET", "/gateway/v1/apps/usage"),
  route(
    "apps.appPlaces.space",
    "GET",
    "/gateway/v1/apps/app-places/spaces/{spaceSlug}",
  ),
  route("apps.dictation.get", "GET", "/gateway/v1/apps/dictation"),
  route("apps.images.get", "GET", "/gateway/v1/apps/images"),
  route("apps.agents.list", "GET", "/gateway/v1/apps/agents"),
  route("apps.agents.change", "POST", "/gateway/v1/apps/agents/command"),
  route("apps.providers.list", "GET", "/gateway/v1/apps/providers"),
  route(
    "apps.providers.connectApiKey",
    "POST",
    "/gateway/v1/apps/providers/{providerId}/api-key",
  ),
  route(
    "apps.providers.connectToken",
    "POST",
    "/gateway/v1/apps/providers/{providerId}/token",
  ),
  route(
    "apps.providers.disconnect",
    "POST",
    "/gateway/v1/apps/providers/{providerId}/disconnect",
  ),
  route(
    "apps.providers.authorize",
    "POST",
    "/gateway/v1/apps/providers/{providerId}/oauth/authorize",
  ),
  route(
    "apps.providers.reply",
    "POST",
    "/gateway/v1/apps/providers/{providerId}/oauth/callback",
  ),
  route(
    "apps.providers.cancel",
    "POST",
    "/gateway/v1/apps/providers/{providerId}/oauth/cancel",
  ),
  route(
    "apps.spaces.profile.update",
    "PATCH",
    "/gateway/v1/apps/spaces/{slug}/profile",
  ),
  route(
    "apps.spaces.executionSettings.update",
    "POST",
    "/gateway/v1/apps/spaces/{slug}/execution-settings",
  ),
  route(
    "apps.spaces.placeTokens.list",
    "GET",
    "/gateway/v1/apps/spaces/{slug}/place-tokens",
  ),
  route(
    "apps.spaces.placeTokens.create",
    "POST",
    "/gateway/v1/apps/spaces/{slug}/place-tokens",
  ),
  route(
    "apps.spaces.placeTokens.revoke",
    "POST",
    "/gateway/v1/apps/spaces/{slug}/place-tokens/{tokenId}/revoke",
  ),
  route(
    "apps.spaces.joinedPlaces.list",
    "GET",
    "/gateway/v1/apps/spaces/{slug}/joined-places",
  ),
  route(
    "apps.spaces.joinedPlaces.release",
    "POST",
    "/gateway/v1/apps/spaces/{slug}/joined-places/{placeId}/release",
  ),
  route(
    "apps.spaces.sharing.get",
    "GET",
    "/gateway/v1/apps/spaces/{spaceSlug}/sharing",
  ),
  route(
    "apps.spaces.invites.create",
    "POST",
    "/gateway/v1/apps/spaces/{spaceSlug}/invites",
  ),
  route(
    "apps.spaces.invites.revoke",
    "POST",
    "/gateway/v1/apps/spaces/{spaceSlug}/invites/{inviteId}/revoke",
  ),
  route(
    "apps.spaces.members.update",
    "POST",
    "/gateway/v1/apps/spaces/{spaceSlug}/members/{memberId}",
  ),
  route("apps.sharedSpaces.list", "GET", "/gateway/v1/apps/shared-spaces"),
  route(
    "apps.sharedSpaces.join",
    "POST",
    "/gateway/v1/apps/shared-spaces/join",
  ),
  route(
    "apps.sharedSpaces.leave",
    "POST",
    "/gateway/v1/apps/shared-spaces/{spaceId}/leave",
  ),
  route(
    "apps.sharedSpaces.accounts.list",
    "GET",
    "/gateway/v1/apps/shared-spaces/{spaceId}/accounts",
  ),
  route("apps.spaces.folders", "GET", "/gateway/v1/apps/spaces/{slug}/folders"),
  route(
    "apps.folders.files.list",
    "GET",
    "/gateway/v1/apps/folders/{folderId}/files",
  ),
  route(
    "apps.folders.files.content",
    "GET",
    "/gateway/v1/apps/folders/{folderId}/files/content",
  ),
  route(
    "apps.folders.files.mutate",
    "POST",
    "/gateway/v1/apps/folders/{folderId}/files/mutate",
  ),
  route("apps.folders.mirrors.list", "GET", "/gateway/v1/apps/folders/mirrors"),
  route(
    "apps.folders.mirrors.inspect",
    "POST",
    "/gateway/v1/apps/folders/mirrors/inspect",
  ),
  route(
    "apps.folders.mirrors.bind",
    "POST",
    "/gateway/v1/apps/folders/mirrors/bind",
  ),
  route(
    "apps.folders.mirrors.unbind",
    "POST",
    "/gateway/v1/apps/folders/mirrors/unbind",
  ),
  route(
    "apps.folders.mirrors.update",
    "POST",
    "/gateway/v1/apps/folders/mirrors/update",
  ),
  route(
    "apps.folders.mirrors.sync",
    "POST",
    "/gateway/v1/apps/folders/mirrors/sync",
  ),
  route(
    "apps.folders.setAuthority",
    "POST",
    "/gateway/v1/apps/folders/authority",
  ),
  route(
    "apps.folderUploads.step",
    "POST",
    "/gateway/v1/apps/folder-uploads/{uploadId}",
  ),
  route("apps.computerSetup.get", "GET", "/gateway/v1/apps/computer-setup"),
  route(
    "apps.computerSetup.change",
    "POST",
    "/gateway/v1/apps/computer-setup/{pluginId}",
  ),
  route(
    "apps.computerStorage.get",
    "GET",
    "/gateway/v1/apps/computer-storage/{computerId}",
  ),
  route(
    "apps.networkOptions.get",
    "GET",
    "/gateway/v1/apps/network-options/{computerId}",
  ),
  route(
    "apps.networkOptions.change",
    "POST",
    "/gateway/v1/apps/network-options/{computerId}/{optionId}",
  ),
  route(
    "apps.appProductPlugins.downloads",
    "POST",
    "/gateway/v1/apps/product-plugins/downloads",
  ),
  route(
    "apps.appProductPlugins.updates",
    "POST",
    "/gateway/v1/apps/product-plugins/updates",
  ),
  route(
    "apps.appProductPlugins.rollback",
    "POST",
    "/gateway/v1/apps/product-plugins/rollback",
  ),
  route(
    "apps.appProductPlugins.updateHistory",
    "GET",
    "/gateway/v1/apps/product-plugins/update-history",
  ),
  route(
    "apps.appProductPlugins.marketplaces.change",
    "POST",
    "/gateway/v1/apps/product-plugins/marketplaces",
  ),
  route(
    "apps.appProductPlugins.marketplaces.refresh",
    "POST",
    "/gateway/v1/apps/product-plugins/marketplaces/refresh",
  ),
  route(
    "apps.appProductPlugins.editCopy",
    "POST",
    "/gateway/v1/apps/product-plugins/{pluginId}/edit-copy",
  ),
  route(
    "apps.appProductPlugins.folders.list",
    "GET",
    "/gateway/v1/apps/product-plugins/folders",
  ),
  route(
    "apps.appProductPlugins.folders.change",
    "POST",
    "/gateway/v1/apps/product-plugins/folders",
  ),
  route("apps.folders.list", "GET", "/gateway/v1/apps/folders"),
  route("apps.folders.change", "POST", "/gateway/v1/apps/folders/command"),
  route("apps.configDrafts.submit", "POST", "/gateway/v1/apps/config-drafts"),
  route(
    "apps.computers.continuity",
    "GET",
    "/gateway/v1/apps/computers/continuity",
  ),
  route(
    "apps.computers.offline.set",
    "POST",
    "/gateway/v1/apps/computers/offline",
  ),
  route("apps.computers.list", "GET", "/gateway/v1/apps/computers"),
  route("apps.computers.change", "POST", "/gateway/v1/apps/computers/command"),
  route(
    "apps.servedPorts.resolve",
    "POST",
    "/gateway/v1/apps/served-ports/resolve",
  ),
  route(
    "apps.spaces.executionSettings",
    "GET",
    "/gateway/v1/apps/spaces/{slug}/execution-settings",
  ),
  route("apps.spaces.tasks", "GET", "/gateway/v1/apps/spaces/{slug}/tasks"),
  route(
    "apps.spaces.documents",
    "GET",
    "/gateway/v1/apps/spaces/{slug}/documents",
  ),
  route(
    "apps.spaces.documentAsset",
    "GET",
    "/gateway/v1/apps/spaces/{slug}/documents/assets/{assetPath}",
  ),
  route(
    "apps.spaces.conversation",
    "GET",
    "/gateway/v1/apps/spaces/{slug}/conversation",
  ),
  route(
    "apps.appTask.react",
    "POST",
    "/gateway/v1/apps/tasks/{taskId}/reactions",
  ),
  route(
    "apps.appTask.authorizations",
    "GET",
    "/gateway/v1/apps/tasks/{taskId}/authorizations",
  ),
  route(
    "apps.appTask.transcript",
    "GET",
    "/gateway/v1/apps/tasks/{taskId}/transcript",
  ),
  route(
    "apps.appTask.snapshot",
    "GET",
    "/gateway/v1/apps/tasks/{taskId}/snapshot",
  ),
  route("apps.pair.create", "POST", "/gateway/v1/apps/pair"),
  route(
    "apps.connection.current",
    "GET",
    "/gateway/v1/apps/connection/current",
  ),
  route(
    "apps.fleet-session.exchange",
    "POST",
    "/gateway/v1/apps/fleet-session/exchange",
  ),
  route("apps.connection.revoke", "POST", "/gateway/v1/apps/connection/revoke"),
  route("apps.user.current", "GET", "/gateway/v1/apps/user"),
  route("apps.runtime.ready", "GET", "/gateway/v1/apps/runtime/ready"),
  route("apps.runtime.lease", "POST", "/gateway/v1/apps/runtime/lease"),
  route("apps.spaces.list", "GET", "/gateway/v1/apps/spaces"),
  route("apps.spaces.create", "POST", "/gateway/v1/apps/spaces"),
  route("apps.spaces.make", "POST", "/gateway/v1/apps/spaces/make"),
  route(
    "apps.spaces.rules.update",
    "PATCH",
    "/gateway/v1/apps/spaces/{spaceSlug}/rules",
  ),
  route("apps.events.stream.deprecated", "GET", "/gateway/v1/apps/events"),
  route("apps.events.create", "POST", "/gateway/v1/apps/events"),
  route("apps.socket.stream", "GET", "/gateway/v1/apps/socket", false),
  route(
    "apps.appProductPlugins.list",
    "GET",
    "/gateway/v1/apps/product-plugins",
  ),
  route(
    "apps.appProductPlugins.install",
    "POST",
    "/gateway/v1/apps/product-plugins/{pluginId}/install",
  ),
  route(
    "apps.appProductPlugins.uninstall",
    "POST",
    "/gateway/v1/apps/product-plugins/{pluginId}/uninstall",
  ),
  route(
    "apps.appProductPlugins.enable",
    "POST",
    "/gateway/v1/apps/product-plugins/{pluginId}/enable",
  ),
  route(
    "apps.appProductPlugins.disable",
    "POST",
    "/gateway/v1/apps/product-plugins/{pluginId}/disable",
  ),
  route("apps.pairedComposer.query", "POST", "/gateway/v1/apps/composer/query"),
  route("apps.appUploads.start", "POST", "/gateway/v1/apps/uploads"),
  route(
    "apps.appUploads.append",
    "POST",
    "/gateway/v1/apps/uploads/{uploadId}/chunks",
  ),
  route(
    "apps.appUploads.complete",
    "POST",
    "/gateway/v1/apps/uploads/{uploadId}/complete",
  ),
  route(
    "apps.appUploads.cancel",
    "POST",
    "/gateway/v1/apps/uploads/{uploadId}/cancel",
  ),
  route("apps.appIntake.submit", "POST", "/gateway/v1/apps/intake"),
  route(
    "apps.appTask.command",
    "POST",
    "/gateway/v1/apps/tasks/{taskId}/command",
  ),
  route("apps.appTask.get", "GET", "/gateway/v1/apps/tasks/{taskId}"),
  route(
    "apps.appCalls.media",
    "POST",
    "/gateway/v1/apps/tasks/{taskId}/attempts/{attemptId}/media",
  ),
  route(
    "apps.appEvidence.list",
    "GET",
    "/gateway/v1/apps/tasks/{taskId}/evidence",
  ),
  route(
    "apps.appEvidence.inspect",
    "GET",
    "/gateway/v1/apps/tasks/{taskId}/evidence/{evidenceId}",
  ),
  route(
    "apps.appEvidence.content",
    "GET",
    "/gateway/v1/apps/tasks/{taskId}/evidence/{evidenceId}/content",
  ),
  route(
    "apps.appMessageFile.content",
    "GET",
    "/gateway/v1/apps/tasks/{taskId}/entries/{entryId}/files/{sha256}",
  ),
  route(
    "apps.pluginsRuntime.react",
    "GET",
    "/gateway/v1/apps/plugins-runtime/react.mjs",
    false,
  ),
  route(
    "apps.pluginsRuntime.reactJsxRuntime",
    "GET",
    "/gateway/v1/apps/plugins-runtime/react-jsx-runtime.mjs",
    false,
  ),
  route(
    "apps.pluginsRuntime.pluginUiHighlight",
    "GET",
    "/gateway/v1/apps/plugins-runtime/plugin-ui-highlight.mjs",
    false,
  ),
] as const

type ClassificationDefaults = Pick<
  FleetVirtualEndpointRouteClassification,
  | "routeClass"
  | "resolver"
  | "authority"
  | "principalModes"
  | "offlineBehavior"
  | "idempotencyLaw"
  | "responseLaw"
  | "streamLaw"
  | "semanticOwner"
>

const classify = (
  operationIds: ReadonlyArray<string>,
  defaults: ClassificationDefaults,
): ReadonlyArray<FleetVirtualEndpointRouteClassification> =>
  operationIds.map((operationId) => ({ operationId, ...defaults }))

const device = ["fleet_device"] as const
const deviceAndManaged = ["fleet_device", "gateway_managed_app"] as const

/** Binding target classification; credential policy enforces the principal split. */
export const FLEET_VIRTUAL_ENDPOINT_ROUTE_CLASSIFICATIONS = [
  ...classify(
    [
      "apps.plugins.list",
      "apps.plugins.space.get",
      "apps.plugins.settings",
      "apps.plugins.setup",
      "apps.plugins.pair",
      "apps.plugins.accounts.change",
    ],
    {
      routeClass: "seat_mutation",
      resolver: "current_seat",
      authority:
        "the person's installed plugins and linked accounts with app-approved Space settings",
      principalModes: device,
      offlineBehavior: "refuse_when_seat_unavailable",
      idempotencyLaw: "request_identity",
      responseLaw:
        "plugin setup metadata or a committed settings and account-link result without secrets",
      streamLaw: "none",
      semanticOwner: "plugin account authority",
    },
  ),
  ...classify(
    [
      "apps.dictation.get",
      "apps.images.get",
      "apps.agents.list",
      "apps.agents.change",
    ],
    {
      routeClass: "seat_mutation",
      resolver: "current_seat",
      authority:
        "the person's paired device and their agent and service settings",
      principalModes: device,
      offlineBehavior: "refuse_when_seat_unavailable",
      idempotencyLaw: "seat_revision_cas",
      responseLaw: "available services and agents or the saved agent list",
      streamLaw: "none",
      semanticOwner: "account settings authority",
    },
  ),
  ...classify(
    [
      "apps.providers.list",
      "apps.providers.connectApiKey",
      "apps.providers.connectToken",
      "apps.providers.disconnect",
      "apps.providers.authorize",
      "apps.providers.reply",
      "apps.providers.cancel",
    ],
    {
      routeClass: "seat_mutation",
      resolver: "current_seat",
      authority:
        "the person's provider connections with explicit paired-device provider permissions",
      principalModes: device,
      offlineBehavior: "refuse_when_seat_unavailable",
      idempotencyLaw: "request_identity",
      responseLaw:
        "provider account metadata or a provider authentication result without credential values",
      streamLaw: "none",
      semanticOwner: "provider account authority",
    },
  ),
  ...classify(["apps.passwords.save"], {
    routeClass: "seat_mutation",
    resolver: "current_seat",
    authority:
      "the person's Passwords vault keychain with explicit paired-device custody permission",
    principalModes: device,
    offlineBehavior: "refuse_when_seat_unavailable",
    idempotencyLaw: "request_identity",
    responseLaw: "the saved token's site, name and holder without its value",
    streamLaw: "none",
    semanticOwner: "Passwords vault authority",
  }),
  ...classify(
    [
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
      "apps.folders.list",
      "apps.folders.change",
      "apps.folders.create",
    ],
    {
      routeClass: "seat_mutation",
      resolver: "current_seat",
      authority:
        "the person's folder inventory and folder authority, with app-approved Space attachments",
      principalModes: device,
      offlineBehavior: "refuse_when_seat_unavailable",
      idempotencyLaw: "seat_revision_cas",
      responseLaw:
        "authorized inventory or the folder authority's committed change",
      streamLaw: "none",
      semanticOwner: "account and folder authority",
    },
  ),
  ...classify(
    [
      "apps.spaces.sharing.get",
      "apps.spaces.invites.create",
      "apps.spaces.invites.revoke",
      "apps.spaces.members.update",
      "apps.sharedSpaces.list",
      "apps.sharedSpaces.join",
      "apps.sharedSpaces.leave",
      "apps.sharedSpaces.accounts.list",
    ],
    {
      routeClass: "entry_local",
      resolver: "entry_computer",
      authority:
        "the person's paired device with sharing permission and the entry computer's owner or guest membership",
      principalModes: device,
      offlineBehavior: "entry_local_only",
      idempotencyLaw: "request_identity",
      responseLaw:
        "the owner's sharing overview, one-time invite or access change, or the person's joined Spaces and model accounts",
      streamLaw: "none",
      semanticOwner: "entry computer shared Space authority",
    },
  ),
  ...classify(
    [
      "apps.spaces.retention",
      "apps.spaces.deletionPreview",
      "apps.spaces.delete",
    ],
    {
      routeClass: "seat_mutation",
      resolver: "current_seat",
      authority:
        "the person's explicit Space deletion permission within the paired app's approved Spaces",
      principalModes: device,
      offlineBehavior: "refuse_when_seat_unavailable",
      idempotencyLaw: "request_identity",
      responseLaw:
        "current retention inventory, a single-use deletion preview, or the committed deletion job",
      streamLaw: "none",
      semanticOwner: "Space retention authority",
    },
  ),
  ...classify(
    [
      "apps.devicePairings.create",
      "apps.devicePairings.get",
      "apps.devices.list",
      "apps.devices.signIns",
      "apps.devices.revokeClient",
      "apps.devices.revokeSignIn",
    ],
    {
      routeClass: "entry_local",
      resolver: "entry_computer",
      authority:
        "a paired personal device explicitly approved to connect devices across every Space",
      principalModes: device,
      offlineBehavior: "entry_local_only",
      idempotencyLaw: "request_identity",
      responseLaw: "a bounded one-time pairing code or its current state",
      streamLaw: "none",
      semanticOwner: "entry computer pairing authority",
    },
  ),
  ...classify(
    [
      "apps.spaces.placeTokens.list",
      "apps.spaces.placeTokens.create",
      "apps.spaces.placeTokens.revoke",
      "apps.spaces.joinedPlaces.list",
      "apps.spaces.joinedPlaces.release",
    ],
    {
      routeClass: "entry_local",
      resolver: "entry_computer",
      authority:
        "the Space owner's scoped phone and the join tokens and joined places of the entry computer, where those machines dial in",
      principalModes: device,
      offlineBehavior: "entry_local_only",
      idempotencyLaw: "request_identity",
      responseLaw:
        "the entry computer's join tokens, a token made once with its secret, or a joined place's state",
      streamLaw: "none",
      semanticOwner: "entry computer joined-place authority",
    },
  ),
  ...classify(["apps.appPlaces.space"], {
    routeClass: "entry_local",
    resolver: "entry_computer",
    authority:
      "the app places a Space's Tasks may use, as the entry computer reads them across the person's computers",
    principalModes: device,
    offlineBehavior: "entry_local_only",
    idempotencyLaw: "request_identity",
    responseLaw:
      "the Space's app places with the state of those on the entry computer",
    streamLaw: "none",
    semanticOwner: "entry computer app place registry",
  }),
  ...classify(["apps.usage.get"], {
    routeClass: "entry_local",
    resolver: "entry_computer",
    authority: "the person's metered usage as the entry computer records it",
    principalModes: device,
    offlineBehavior: "entry_local_only",
    idempotencyLaw: "request_identity",
    responseLaw:
      "the entry computer's usage export for the period and scope asked",
    streamLaw: "none",
    semanticOwner: "entry computer usage accounting",
  }),
  ...classify(
    [
      "apps.computerSetup.get",
      "apps.computerSetup.change",
      "apps.computerStorage.get",
      "apps.networkOptions.get",
      "apps.networkOptions.change",
      "apps.computers.list",
      "apps.computers.continuity",
      "apps.computers.offline.set",
      "apps.computers.change",
    ],
    {
      routeClass: "entry_local",
      resolver: "entry_computer",
      authority:
        "the person's scoped phone and the entry computer's pairing service",
      principalModes: device,
      offlineBehavior: "entry_local_only",
      idempotencyLaw: "request_identity",
      responseLaw: "the entry computer's pairing overview or pairing decision",
      streamLaw: "none",
      semanticOwner: "entry computer pairing authority",
    },
  ),
  ...classify(["apps.servedPorts.resolve"], {
    routeClass: "entry_local",
    resolver: "entry_computer",
    authority:
      "the Task's own person, answered by the computer the app is connected through for the entrance the request came in at",
    principalModes: device,
    offlineBehavior: "entry_local_only",
    idempotencyLaw: "not_applicable",
    responseLaw:
      "what the port is for a caller at that entrance: open or closed, and the address or one-use link to reach it, or why it cannot be reached",
    streamLaw: "none",
    semanticOwner: "served port reach",
  }),
  ...classify(["apps.appCalls.media"], {
    routeClass: "entry_local",
    resolver: "entry_computer",
    authority:
      "running call controlled by the person within the device's Space grant",
    principalModes: device,
    offlineBehavior: "entry_local_only",
    idempotencyLaw: "not_applicable",
    responseLaw: "one media exchange per running Attempt or explicit refusal",
    streamLaw: "none",
    semanticOwner: "live call media exchange",
  }),
  ...classify(["apps.pair.create"], {
    routeClass: "entry_local",
    resolver: "none",
    authority: "issuer Gateway pairing authority",
    principalModes: ["unauthenticated_pairing"],
    offlineBehavior: "online_only",
    idempotencyLaw: "request_identity",
    responseLaw: "issuer-computer pairing response only",
    streamLaw: "none",
    semanticOwner: "issuer Gateway pairing authority",
  }),
  ...classify(
    [
      "apps.connection.current",
      "apps.fleet-session.exchange",
      "apps.connection.revoke",
      "apps.user.current",
      "apps.runtime.ready",
      "apps.runtime.lease",
      "apps.events.create",
    ],
    {
      routeClass: "entry_local",
      resolver: "entry_computer",
      authority: "computer-local app session and managed runtime authority",
      principalModes: deviceAndManaged,
      offlineBehavior: "entry_local_only",
      idempotencyLaw: "request_identity",
      responseLaw: "entry-computer response; never forwarded",
      streamLaw: "none",
      semanticOwner: "computer-local app session authority",
    },
  ),
  ...classify(["apps.socket.stream"], {
    routeClass: "entry_local",
    resolver: "entry_computer",
    authority: "entry-computer Observer and app runtime streams",
    principalModes: deviceAndManaged,
    offlineBehavior: "entry_local_only",
    idempotencyLaw: "not_applicable",
    responseLaw: "entry-computer frames only; never forwarded",
    streamLaw: "none",
    semanticOwner: "entry-computer stream authority",
  }),
  ...classify(["apps.events.stream.deprecated"], {
    routeClass: "entry_local",
    resolver: "entry_computer",
    authority: "removed runtime socket endpoint",
    principalModes: deviceAndManaged,
    offlineBehavior: "entry_local_only",
    idempotencyLaw: "not_applicable",
    responseLaw: "typed removed-endpoint response",
    streamLaw: "removed_endpoint",
    semanticOwner: "retired endpoint authority",
  }),
  ...classify(
    [
      "apps.pluginsRuntime.react",
      "apps.pluginsRuntime.reactJsxRuntime",
      "apps.pluginsRuntime.pluginUiHighlight",
    ],
    {
      routeClass: "entry_local",
      resolver: "entry_computer",
      authority: "entry-computer prepared plugin runtime artifact",
      principalModes: deviceAndManaged,
      offlineBehavior: "entry_local_only",
      idempotencyLaw: "not_applicable",
      responseLaw: "immutable prepared artifact response",
      streamLaw: "none",
      semanticOwner: "prepared plugin runtime artifact authority",
    },
  ),
  ...classify(["apps.appTask.react"], {
    routeClass: "entry_local",
    resolver: "entry_computer",
    authority:
      "authenticated person's conversation Journal under the paired device's Space grant",
    principalModes: device,
    offlineBehavior: "entry_local_only",
    idempotencyLaw: "stable_effect_once",
    responseLaw: "persisted reaction and authorized conversation transcript",
    streamLaw: "none",
    semanticOwner: "conversation Journal",
  }),
  ...classify(["apps.appIntake.submit"], {
    routeClass: "entry_local",
    resolver: "entry_computer",
    authority:
      "entry-computer turn intake under the device's app and Space grant",
    principalModes: device,
    offlineBehavior: "entry_local_only",
    idempotencyLaw: "stable_effect_once",
    responseLaw:
      "the turn's outcome or the answer's result from the entry computer",
    streamLaw: "none",
    semanticOwner: "entry-computer turn intake",
  }),
  ...classify(["apps.configDrafts.submit"], {
    routeClass: "entry_local",
    resolver: "entry_computer",
    authority:
      "the person's drafted change, applied as the person on the entry computer under the device's app, Space and management grants",
    principalModes: device,
    offlineBehavior: "entry_local_only",
    idempotencyLaw: "request_identity",
    responseLaw:
      "what the change did and whether its card was answered, from the entry computer",
    streamLaw: "none",
    semanticOwner: "Gateway drafted-change apply",
  }),
  ...classify(["apps.spaces.list"], {
    routeClass: "projection_read",
    resolver: "local_projection",
    authority: "local entitled projection at an explicit fact frontier",
    principalModes: device,
    offlineBehavior: "frontier_marked_or_refuse",
    idempotencyLaw: "not_applicable",
    responseLaw:
      "deterministic projection page with frontier and explicit gaps",
    streamLaw: "none",
    semanticOwner: "local entitled fleet projection authority",
  }),
  ...classify(
    [
      "apps.appTask.transcript",
      "apps.appTask.snapshot",
      "apps.spaces.conversation",
      "apps.spaces.executionSettings",
      "apps.spaces.folders",
      "apps.spaces.tasks",
      "apps.spaces.documents",
      "apps.spaces.documentAsset",
      "apps.appTask.authorizations",
      "apps.appTask.get",
      "apps.appEvidence.list",
      "apps.appEvidence.inspect",
      "apps.appEvidence.content",
      "apps.appMessageFile.content",
    ],
    {
      routeClass: "projection_read",
      resolver: "local_projection",
      authority:
        "local entitled root Task, Task, Evidence, or upload projection",
      principalModes: device,
      offlineBehavior: "frontier_marked_or_refuse",
      idempotencyLaw: "not_applicable",
      responseLaw: "frontier-identified projection or explicit gap/refusal",
      streamLaw: "none",
      semanticOwner: "local domain projection authority",
    },
  ),
  ...classify(
    [
      "apps.spaces.create",
      "apps.spaces.make",
      "apps.spaces.rules.update",
      "apps.spaces.profile.update",
      "apps.spaces.executionSettings.update",
      "apps.appUploads.start",
      "apps.appUploads.append",
      "apps.appUploads.complete",
      "apps.appUploads.cancel",
    ],
    {
      routeClass: "seat_mutation",
      resolver: "current_seat",
      authority: "exact current Space or upload-authority seat",
      principalModes: device,
      offlineBehavior: "refuse_when_seat_unavailable",
      idempotencyLaw: "seat_revision_cas",
      responseLaw:
        "seat-authoritative response at the validated epoch and revision",
      streamLaw: "none",
      semanticOwner: "current Space or upload seat authority",
    },
  ),
  ...classify(["apps.appTask.command"], {
    routeClass: "seat_mutation",
    resolver: "current_seat",
    authority:
      "the root Task's root or addressed Task seat, reached from the entry computer through the Journal command outbox",
    principalModes: device,
    offlineBehavior: "relay_queue_after_target_resolution",
    idempotencyLaw: "stable_effect_once",
    responseLaw:
      "the seat holder's decision once delivered, otherwise the accepted command awaiting delivery",
    streamLaw: "none",
    semanticOwner: "the root Task's root or addressed Task seat authority",
  }),
  ...classify(
    [
      "apps.appProductPlugins.downloads",
      "apps.appProductPlugins.updates",
      "apps.appProductPlugins.rollback",
      "apps.appProductPlugins.updateHistory",
      "apps.appProductPlugins.marketplaces.change",
      "apps.appProductPlugins.marketplaces.refresh",
      "apps.appProductPlugins.editCopy",
      "apps.appProductPlugins.folders.list",
      "apps.appProductPlugins.folders.change",
      "apps.appProductPlugins.list",
      "apps.appProductPlugins.install",
      "apps.appProductPlugins.uninstall",
      "apps.appProductPlugins.enable",
      "apps.appProductPlugins.disable",
      "apps.pairedComposer.query",
    ],
    {
      routeClass: "seat_mutation",
      resolver: "current_seat",
      authority: "exact addressed proposal or plugin-authority seat",
      principalModes: device,
      offlineBehavior: "refuse_when_seat_unavailable",
      idempotencyLaw: "seat_revision_cas",
      responseLaw:
        "seat-authoritative response at the validated epoch and revision",
      streamLaw: "none",
      semanticOwner: "addressed proposal and placement seat authority",
    },
  ),
] as const

export class FleetVirtualEndpointRouteManifestError extends Data.TaggedError(
  "FleetVirtualEndpointRouteManifestError",
)<{
  readonly code:
    | "invalid_schema"
    | "duplicate_route"
    | "duplicate_operation"
    | "wildcard_route"
    | "unclassified_route"
    | "unused_classification"
    | "invalid_queue_law"
    | "invalid_principal_law"
    | "ticket_vocabulary"
    | "substituted_owner"
  readonly detail: string
}> {}

function routeKey(
  route: Pick<FleetVirtualEndpointProductionRoute, "method" | "pathTemplate">,
) {
  return `${route.method} ${route.pathTemplate}`
}

function repeated(values: ReadonlyArray<string>): ReadonlyArray<string> {
  const seen = new Set<string>()
  const duplicates = new Set<string>()
  for (const value of values) {
    if (seen.has(value)) duplicates.add(value)
    seen.add(value)
  }
  return [...duplicates].sort()
}

export function validateFleetVirtualEndpointRouteManifest(input: {
  readonly productionRoutes: ReadonlyArray<unknown>
  readonly classifications: ReadonlyArray<unknown>
}) {
  return Effect.gen(function* () {
    const productionRoutes = yield* Schema.decodeUnknownEffect(
      Schema.Array(FleetVirtualEndpointProductionRouteSchema),
    )(input.productionRoutes, { onExcessProperty: "error" }).pipe(
      Effect.mapError(
        (error) =>
          new FleetVirtualEndpointRouteManifestError({
            code: "invalid_schema",
            detail: String(error),
          }),
      ),
    )
    const classifications = yield* Schema.decodeUnknownEffect(
      Schema.Array(FleetVirtualEndpointRouteClassificationSchema),
    )(input.classifications, { onExcessProperty: "error" }).pipe(
      Effect.mapError(
        (error) =>
          new FleetVirtualEndpointRouteManifestError({
            code: "invalid_schema",
            detail: String(error),
          }),
      ),
    )

    const ticketVocabulary =
      /\b(?:[A-Z]{2,}-)+[0-9]{3}\b|\b[A-Z]{2,}(?:-[A-Z]{2,}){2,}\b/u
    if (
      classifications.some((entry) =>
        ticketVocabulary.test(JSON.stringify(entry)),
      )
    ) {
      return yield* new FleetVirtualEndpointRouteManifestError({
        code: "ticket_vocabulary",
        detail:
          "Route classifications must name semantic authorities, not tracker tickets.",
      })
    }

    const expectedOwners = new Map(
      FLEET_VIRTUAL_ENDPOINT_ROUTE_CLASSIFICATIONS.map(
        ({ operationId, semanticOwner }) => [operationId, semanticOwner],
      ),
    )
    const substitutedOwners = classifications.filter(
      ({ operationId, semanticOwner }) =>
        expectedOwners.has(operationId) &&
        expectedOwners.get(operationId) !== semanticOwner,
    )
    if (substitutedOwners.length > 0) {
      return yield* new FleetVirtualEndpointRouteManifestError({
        code: "substituted_owner",
        detail: substitutedOwners
          .map(({ operationId }) => operationId)
          .sort()
          .join(", "),
      })
    }

    const duplicateRoutes = repeated(productionRoutes.map(routeKey))
    if (duplicateRoutes.length > 0) {
      return yield* new FleetVirtualEndpointRouteManifestError({
        code: "duplicate_route",
        detail: duplicateRoutes.join(", "),
      })
    }
    const duplicateOperations = repeated([
      ...productionRoutes.map(({ operationId }) => `route:${operationId}`),
      ...classifications.map(({ operationId }) => `class:${operationId}`),
    ])
    const duplicateRouteOperations = repeated(
      productionRoutes.map(({ operationId }) => operationId),
    )
    const duplicateClassOperations = repeated(
      classifications.map(({ operationId }) => operationId),
    )
    if (
      duplicateOperations.length > 0 ||
      duplicateRouteOperations.length > 0 ||
      duplicateClassOperations.length > 0
    ) {
      return yield* new FleetVirtualEndpointRouteManifestError({
        code: "duplicate_operation",
        detail: [...duplicateRouteOperations, ...duplicateClassOperations]
          .sort()
          .join(", "),
      })
    }
    const wildcardRoutes = productionRoutes.filter(
      ({ pathTemplate }) =>
        pathTemplate.includes("*") ||
        pathTemplate.includes("{path}") ||
        pathTemplate.includes("{proxy}"),
    )
    if (wildcardRoutes.length > 0) {
      return yield* new FleetVirtualEndpointRouteManifestError({
        code: "wildcard_route",
        detail: wildcardRoutes.map(routeKey).join(", "),
      })
    }

    const routeOperations = new Set(
      productionRoutes.map(({ operationId }) => operationId),
    )
    const classificationByOperation = new Map(
      classifications.map((classification) => [
        classification.operationId,
        classification,
      ]),
    )
    const unclassified = [...routeOperations].filter(
      (operationId) => !classificationByOperation.has(operationId),
    )
    if (unclassified.length > 0) {
      return yield* new FleetVirtualEndpointRouteManifestError({
        code: "unclassified_route",
        detail: unclassified.sort().join(", "),
      })
    }
    const unused = [...classificationByOperation.keys()].filter(
      (operationId) => !routeOperations.has(operationId),
    )
    if (unused.length > 0) {
      return yield* new FleetVirtualEndpointRouteManifestError({
        code: "unused_classification",
        detail: unused.sort().join(", "),
      })
    }

    for (const classification of classifications) {
      const principalModes = classification.principalModes
      const hasDuplicatePrincipal =
        new Set(principalModes).size !== principalModes.length
      const isPairingOperation =
        classification.operationId.startsWith("apps.pair.")
      const invalidPairingPrincipal = isPairingOperation
        ? principalModes.length !== 1 ||
          principalModes[0] !== "unauthenticated_pairing"
        : principalModes.includes("unauthenticated_pairing")
      const managedAtPeer =
        classification.routeClass !== "entry_local" &&
        principalModes.includes("gateway_managed_app")
      if (
        principalModes.length === 0 ||
        hasDuplicatePrincipal ||
        invalidPairingPrincipal ||
        (isPairingOperation && classification.resolver !== "none") ||
        managedAtPeer
      ) {
        return yield* new FleetVirtualEndpointRouteManifestError({
          code: "invalid_principal_law",
          detail: `${classification.operationId}:${classification.routeClass}:${principalModes.join(",")}`,
        })
      }
    }

    const queueLaw = new Map([
      [
        "apps.appTask.command",
        { routeClass: "seat_mutation", resolver: "current_seat" },
      ],
    ])
    const queueable = classifications.filter(
      ({ offlineBehavior }) =>
        offlineBehavior === "relay_queue_after_target_resolution",
    )
    if (
      queueable.length !== queueLaw.size ||
      queueable.some((classification) => {
        const law = queueLaw.get(classification.operationId)
        return (
          law === undefined ||
          classification.routeClass !== law.routeClass ||
          classification.resolver !== law.resolver ||
          classification.idempotencyLaw !== "stable_effect_once"
        )
      })
    ) {
      return yield* new FleetVirtualEndpointRouteManifestError({
        code: "invalid_queue_law",
        detail:
          "Only the seat-resolved apps.appTask.command may be effect-once queueable.",
      })
    }

    return { productionRoutes, classifications } as const
  })
}

export const FLEET_VIRTUAL_ENDPOINT_ROUTE_MANIFEST = Effect.runSync(
  validateFleetVirtualEndpointRouteManifest({
    productionRoutes: FLEET_VIRTUAL_ENDPOINT_PRODUCTION_ROUTES,
    classifications: FLEET_VIRTUAL_ENDPOINT_ROUTE_CLASSIFICATIONS,
  }),
)

function pathTemplateMatches(pathTemplate: string, pathname: string): boolean {
  const templateSegments = pathTemplate.split("/")
  const pathSegments = pathname.split("/")
  if (templateSegments.length !== pathSegments.length) return false
  return templateSegments.every((segment, index) => {
    const candidate = pathSegments[index]
    if (/^\{[A-Za-z][A-Za-z0-9]*\}$/.test(segment)) {
      return candidate !== undefined && candidate.length > 0
    }
    return segment === candidate
  })
}

export function classifyFleetVirtualEndpointRoute(
  method: string,
  pathname: string,
):
  | {
      readonly productionRoute: FleetVirtualEndpointProductionRoute
      readonly classification: FleetVirtualEndpointRouteClassification
    }
  | undefined {
  const normalizedMethod = method.toUpperCase()
  const productionRoute =
    FLEET_VIRTUAL_ENDPOINT_ROUTE_MANIFEST.productionRoutes.find(
      (candidate) =>
        candidate.method === normalizedMethod &&
        pathTemplateMatches(candidate.pathTemplate, pathname),
    )
  if (!productionRoute) return undefined
  const classification =
    FLEET_VIRTUAL_ENDPOINT_ROUTE_MANIFEST.classifications.find(
      (candidate) => candidate.operationId === productionRoute.operationId,
    )!
  return { productionRoute, classification }
}
