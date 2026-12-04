import { Schema } from "effect"
import { GatewayApiHttpMethodSchema } from "@outer/gate/contracts/gateway-api-disposition"

export const GatewayNonApiSurfaceSchema = Schema.Literals([
  "web_shell",
  "server_control",
  "probe",
  "static_asset",
  "browser_callback",
  "public_ingress",
  "peer",
])
export type GatewayNonApiSurface = Schema.Schema.Type<
  typeof GatewayNonApiSurfaceSchema
>

export const GatewayNonApiRouteSchema = Schema.Struct({
  id: Schema.String,
  method: GatewayApiHttpMethodSchema,
  path: Schema.String,
  surface: GatewayNonApiSurfaceSchema,
  purpose: Schema.String,
})
export type GatewayNonApiRoute = Schema.Schema.Type<
  typeof GatewayNonApiRouteSchema
>

export const GATEWAY_NON_API_ROUTES = [
  {
    id: "desktop.selectedGateway",
    method: "GET",
    path: "/__outer/desktop/client-live/selected-gateway",
    surface: "web_shell",
    purpose:
      "The Gateway the desktop shell has selected, for loopback with the bootstrap secret or a bearer.",
  },
  {
    id: "web.bootstrap",
    method: "GET",
    path: "/__outer/web/bootstrap",
    surface: "web_shell",
    purpose:
      "The served web shell's first token, for loopback with the bootstrap secret or a bearer.",
  },
  {
    id: "web.clientLive.sessions.open",
    method: "POST",
    path: "/__outer/web/client-live/sessions",
    surface: "web_shell",
    purpose:
      "Opens the web app's physical session from the Gateway's own origin, signed out until login.",
  },
  {
    id: "web.clientLive.sessions.release",
    method: "DELETE",
    path: "/__outer/web/client-live/sessions/{sessionId}",
    surface: "web_shell",
    purpose: "Releases a web physical session by the holder of its id.",
  },
  {
    id: "web.clientLive.sessions.events",
    method: "GET",
    path: "/__outer/web/client-live/sessions/{sessionId}/events",
    surface: "web_shell",
    purpose:
      "Server-sent events of a web physical session to the holder of its id.",
  },
  {
    id: "web.clientLive.sessions.login",
    method: "POST",
    path: "/__outer/web/client-live/sessions/{sessionId}/login",
    surface: "web_shell",
    purpose:
      "Signs a web physical session in with a password and sets the remembered sign-in cookie.",
  },
  {
    id: "web.clientLive.sessions.logout",
    method: "POST",
    path: "/__outer/web/client-live/sessions/{sessionId}/logout",
    surface: "web_shell",
    purpose: "Signs a web physical session out and expires its cookie.",
  },
  {
    id: "web.clientLive.sessions.pair",
    method: "POST",
    path: "/__outer/web/client-live/sessions/{sessionId}/pair",
    surface: "web_shell",
    purpose:
      "Signs a web physical session in with a device pairing code and sets the remembered sign-in cookie.",
  },
  {
    id: "web.localToken.refresh",
    method: "POST",
    path: "/__outer/web/local-token/refresh",
    surface: "web_shell",
    purpose:
      "Refreshes the local web shell's token under the same loopback or bearer gate.",
  },
  {
    id: "computers.pair.release",
    method: "POST",
    path: "/gateway/v1/computers/pair/release",
    surface: "web_shell",
    purpose:
      "This computer's desktop app reports the Outer release it runs, over loopback with the Gateway's bootstrap secret.",
  },
  {
    id: "server.shutdown",
    method: "POST",
    path: "/__outer/server/shutdown",
    surface: "server_control",
    purpose: "Stops the Gateway for the launcher that holds its token.",
  },
  {
    id: "desktop.servedWebApp",
    method: "POST",
    path: "/__outer/desktop/served-web-app",
    surface: "server_control",
    purpose:
      "This computer's desktop app turns serving the web app on or off at once, over loopback with the Gateway's bootstrap secret.",
  },
  {
    id: "desktop.seatsHandOver",
    method: "POST",
    path: "/__outer/desktop/seats-hand-over",
    surface: "server_control",
    purpose:
      "This computer's desktop app hands the seats this computer holds to the person's other computers before the computer sleeps, over loopback with the Gateway's bootstrap secret.",
  },
  {
    id: "desktop.seatsTakeBack",
    method: "POST",
    path: "/__outer/desktop/seats-take-back",
    surface: "server_control",
    purpose:
      "This computer's desktop app asks back the seats of Tasks chosen to run only on this computer once the computer wakes, over loopback with the Gateway's bootstrap secret.",
  },
  {
    id: "desktop.networkOptionProxies",
    method: "GET",
    path: "/__outer/desktop/network-option-proxies",
    surface: "server_control",
    purpose:
      "This computer's desktop app reads, for each ready network option that connects out through a proxy, the option, the proxy's address and what authorizes it, over loopback with the Gateway's bootstrap secret.",
  },
  {
    id: "gateway.version",
    method: "GET",
    path: "/gateway/version",
    surface: "probe",
    purpose: "The running Gateway's version for a launcher probe.",
  },
  {
    id: "apps.pluginsRuntime.pluginUiHighlight",
    method: "GET",
    path: "/gateway/v1/apps/plugins-runtime/plugin-ui-highlight.mjs",
    surface: "static_asset",
    purpose:
      "The code highlighting module a plugin UI imports from the host page.",
  },
  {
    id: "apps.pluginsRuntime.reactJsxRuntime",
    method: "GET",
    path: "/gateway/v1/apps/plugins-runtime/react-jsx-runtime.mjs",
    surface: "static_asset",
    purpose:
      "The JSX runtime module a plugin UI imports, bound to the host page's runtime.",
  },
  {
    id: "apps.pluginsRuntime.react",
    method: "GET",
    path: "/gateway/v1/apps/plugins-runtime/react.mjs",
    surface: "static_asset",
    purpose:
      "The React module a plugin UI imports, bound to the host page's React runtime.",
  },
  {
    id: "plugin.image",
    method: "GET",
    path: "/gateway/v1/plugin-images/{sha256}",
    surface: "static_asset",
    purpose:
      "A product plugin's image, served by its own sha256 and cached immutably.",
  },
  {
    id: "task.messageFilePlayback.serve",
    method: "GET",
    path: "/gateway/v1/message-file-playback/{ticket}",
    surface: "static_asset",
    purpose:
      "A file on a Task's message, served with byte ranges to a media element by the short-lived, unguessable ticket task.messageFilePlayback gave a person who may read the Task.",
  },
  {
    id: "mcp.oauthCallback",
    method: "GET",
    path: "/gateway/v1/mcp-oauth/callback/{personId}/{serverId}/{spaceId}",
    surface: "browser_callback",
    purpose:
      "The page an MCP server's OAuth sign-in returns the browser to; it finishes the connection and answers HTML.",
  },
  {
    id: "pluginSetup.callback",
    method: "GET",
    path: "/gateway/v1/plugin-setup/callback/{personId}/{pluginId}",
    surface: "browser_callback",
    purpose:
      "Where a plugin's browser setup returns; finishes the setup and shows a page saying whether it is set up.",
  },
  {
    id: "signIn.form",
    method: "GET",
    path: "/gateway/v1/sign-in/{loginId}/form",
    surface: "browser_callback",
    purpose:
      "A page that posts a sign-in's form to the provider's page, for a sign-in step that starts with a form, such as creating a GitHub App from its manifest.",
  },
  {
    id: "signIn.return",
    method: "GET",
    path: "/gateway/v1/sign-in/{loginId}/return",
    surface: "browser_callback",
    purpose:
      "Where a provider's page returns the browser during a sign-in; hands the page's query to the waiting sign-in and shows a page saying so.",
  },
  {
    id: "webhooks.receive",
    method: "POST",
    path: "/gateway/v1/webhooks/{endpointId}",
    surface: "public_ingress",
    purpose:
      "Third-party webhook delivery to an endpoint verified by its body signature, as a standing Task's trigger uses.",
  },
  {
    id: "webhooks.receiveWithSecret",
    method: "POST",
    path: "/gateway/v1/webhooks/{endpointId}/{secret}",
    surface: "public_ingress",
    purpose:
      "Third-party webhook delivery to an endpoint verified by the secret in its URL.",
  },
  {
    id: "connectivity.handshake",
    method: "POST",
    path: "/gateway/v1/connectivity/handshake",
    surface: "peer",
    purpose:
      "Another Gateway checks this Gateway's identity attestation before it connects.",
  },
  {
    id: "plugins.commands",
    method: "GET",
    path: "/gateway/v1/plugin-commands",
    surface: "server_control",
    purpose:
      "The outer command reads the commands the plugins a person has on in a Space add to it, before it opens a plugin command's socket.",
  },
  {
    id: "plugins.commandStream",
    method: "GET",
    path: "/gateway/v1/plugin-commands/stream",
    surface: "server_control",
    purpose:
      "The outer command runs a plugin's command, such as outer terminal attach, as a socket upgrade whose first frame names the command, and streams to the plugin's server in a place.",
  },
  {
    id: "computers.computerService",
    method: "GET",
    path: "/gateway/v1/computers/computer-service",
    surface: "peer",
    purpose:
      "A paired computer opens a byte stream to a service this computer lists for a Space, as a socket upgrade.",
  },
  {
    id: "computers.computerSetup",
    method: "POST",
    path: "/gateway/v1/computers/computer-setup",
    surface: "peer",
    purpose:
      "Another computer of the same person passes a setup retry or administrator password for a plugin.",
  },
  {
    id: "computers.computerLead",
    method: "POST",
    path: "/gateway/v1/computers/computer-lead",
    surface: "peer",
    purpose:
      "The person's computers tell each other which computer leads them and which they have not heard, and ask the lead to grant or push its grants of the seats of a computer that is away or removed.",
  },
  {
    id: "computers.computerStatus",
    method: "POST",
    path: "/gateway/v1/computers/computer-status",
    surface: "peer",
    purpose:
      "Another computer of the same person asks how things stand on this computer now, which it shows without keeping.",
  },
  {
    id: "computers.seatsHandedOver",
    method: "POST",
    path: "/gateway/v1/computers/seats-handed-over",
    surface: "peer",
    purpose:
      "Another computer of the same person, about to sleep, quit or update, asks this computer to take the seats it parked for it.",
  },
  {
    id: "computers.computerStatusChanged",
    method: "POST",
    path: "/gateway/v1/computers/computer-status-changed",
    surface: "peer",
    purpose:
      "Another computer of the same person says how things stand on it changed, so this computer's screens read it again.",
  },
  {
    id: "computers.spaceVmRebuild",
    method: "POST",
    path: "/gateway/v1/computers/space-vm-rebuild",
    surface: "peer",
    purpose:
      "Another computer of the same person asks this computer to rebuild a Space's setup of a VM this computer hosts.",
  },
  {
    id: "computers.spaceVmSetupStatus",
    method: "POST",
    path: "/gateway/v1/computers/space-vm-setup-status",
    surface: "peer",
    purpose:
      "Another computer of the same person reads how this computer set up a Space's VM it hosts, with its setup log.",
  },
  {
    id: "computers.spacePlaceRunning",
    method: "POST",
    path: "/gateway/v1/computers/space-place-running",
    surface: "peer",
    purpose:
      "Another computer of the same person reads which instances of a place this computer runs for a Space now.",
  },
  {
    id: "computers.computerStorage",
    method: "POST",
    path: "/gateway/v1/computers/computer-storage",
    surface: "peer",
    purpose:
      "Another computer of the same person asks how much disk space Outer takes on this computer.",
  },
  {
    id: "computers.passwordCheck",
    method: "POST",
    path: "/gateway/v1/computers/password-check",
    surface: "peer",
    purpose:
      "Another computer of the same person, holding no password of theirs, asks whether the password typed to sign in there is the person's password on this computer.",
  },
  {
    id: "computers.addresses",
    method: "POST",
    path: "/gateway/v1/computers/addresses",
    surface: "peer",
    purpose:
      "A paired computer gives its signed list of addresses and gets this computer's in return.",
  },
  {
    id: "computers.addresses.signed",
    method: "GET",
    path: "/gateway/v1/computers/addresses",
    surface: "probe",
    purpose:
      "This computer's signed list of its addresses and certificate, and nothing else, without sign-in on every entrance, so a paired computer or app whose saved certificate this computer no longer presents can check the new one with the computer's key.",
  },
  {
    id: "computers.devicePairings",
    method: "POST",
    path: "/gateway/v1/computers/device-pairings",
    surface: "peer",
    purpose:
      "Another computer of the same person asks this computer to make a device pairing code for a Connect a device card whose Task this computer holds, or reads that pairing's state.",
  },
  {
    id: "computers.networkOptions",
    method: "POST",
    path: "/gateway/v1/computers/network-options",
    surface: "peer",
    purpose:
      "Another computer of the same person reads or changes this computer's network options.",
  },
  {
    id: "computers.computerTranscription",
    method: "POST",
    path: "/gateway/v1/computers/computer-transcription",
    surface: "peer",
    purpose:
      "Another computer of the same person passes a clip to a computer set up to transcribe it.",
  },
  {
    id: "computers.callMedia",
    method: "POST",
    path: "/gateway/v1/computers/call-media",
    surface: "peer",
    purpose:
      "Another computer of the same person passes a device's offer to the computer running the call's Attempt and gets the provider's answer back.",
  },
  {
    id: "computers.taskCreate",
    method: "POST",
    path: "/gateway/v1/computers/task-create",
    surface: "peer",
    purpose:
      "Another computer of the same person creates new root Tasks on this computer, the Space's manager computer, so they are born where they think.",
  },
  {
    id: "computers.declaredRoot",
    method: "POST",
    path: "/gateway/v1/computers/declared-root",
    surface: "peer",
    purpose:
      "The computer that holds a Space's folder, which decides the roots the Space declares, has this computer, the Space's manager computer, admit one, so it is born where it thinks.",
  },
  {
    id: "computers.places",
    method: "POST",
    path: "/gateway/v1/computers/places",
    surface: "peer",
    purpose:
      "Another computer of the same person runs one step of a Task's call in a place this computer hosts: opening the place with the Task's files, the call, waiting on it, its copy of the files, or closing it.",
  },
  {
    id: "computers.servedPorts",
    method: "POST",
    path: "/gateway/v1/computers/served-ports",
    surface: "peer",
    purpose:
      "Another computer of the same person asks the computer a Task thinks on what one of the Task's open ports is for a reader on another device: the address to open or connect to, or why it is closed or cannot be opened from there.",
  },
  {
    id: "computers.placeNotices",
    method: "POST",
    path: "/gateway/v1/computers/place-notices",
    surface: "peer",
    purpose:
      "The computer hosting a place tells the computer running a Task that a background command the Task started there has ended.",
  },
  {
    id: "computers.harnessSessions",
    method: "POST",
    path: "/gateway/v1/computers/harness-sessions",
    surface: "peer",
    purpose:
      "The computer a Task thought on hands the Task's harness session to the computer taking its seat, so the Task's next turn there continues the same conversation.",
  },
  {
    id: "computers.folderUpload",
    method: "POST",
    path: "/gateway/v1/computers/folder-upload",
    surface: "peer",
    purpose:
      "Another computer of the same person passes one step of a folder upload from the person's device to the computer that keeps the upload and holds the new folder.",
  },
  {
    id: "computers.placeAdministrator",
    method: "POST",
    path: "/gateway/v1/computers/place-administrator",
    surface: "peer",
    purpose:
      "A person's administrator password passed once from one of their computers to the computer setting up a place.",
  },
  {
    id: "computers.factSync.blob",
    method: "POST",
    path: "/gateway/v1/computers/fact-sync/blob",
    surface: "peer",
    purpose:
      "A paired computer pulls a message file, a plugin build file or a Folder bundle.",
  },
  {
    id: "computers.factSync.bootstrap",
    method: "POST",
    path: "/gateway/v1/computers/fact-sync/bootstrap",
    surface: "peer",
    purpose:
      "A paired computer asks for the signed replica bootstrap of a Space it may hold.",
  },
  {
    id: "computers.factSync.changed",
    method: "POST",
    path: "/gateway/v1/computers/fact-sync/changed",
    surface: "peer",
    purpose:
      "Retired at peer protocol 60, when the feed replaced it: an older computer is answered with the typed protocol refusal.",
  },
  {
    id: "computers.factSync.content",
    method: "POST",
    path: "/gateway/v1/computers/fact-sync/content",
    surface: "peer",
    purpose: "A paired computer pulls the content behind admitted facts.",
  },
  {
    id: "computers.factSync.feed",
    method: "GET",
    path: "/gateway/v1/computers/fact-sync/feed",
    surface: "peer",
    purpose:
      "Two paired computers hold one socket between them, as a socket upgrade, over which each follows the other's records in the order that computer admitted them and hears the other is there.",
  },
  {
    id: "computers.factSync.instance",
    method: "POST",
    path: "/gateway/v1/computers/fact-sync/instance",
    surface: "peer",
    purpose:
      "Two paired computers exchange presence together with which running copy of each answered, so a computer that hears two copies of one computer running at once tells both which one stays.",
  },
  {
    id: "computers.factSync.own",
    method: "POST",
    path: "/gateway/v1/computers/fact-sync/own",
    surface: "peer",
    purpose:
      "A computer that has just started asks a paired computer how far that computer holds the streams it signed itself.",
  },
  {
    id: "computers.factSync.owner",
    method: "POST",
    path: "/gateway/v1/computers/fact-sync/owner",
    surface: "peer",
    purpose: "A paired computer reads the owner stream of fleet facts.",
  },
  {
    id: "computers.factSync.ranges",
    method: "POST",
    path: "/gateway/v1/computers/fact-sync/ranges",
    surface: "peer",
    purpose:
      "A paired computer pulls ranges of several fleet fact streams under one signed statement of their heads.",
  },
  {
    id: "computers.factSync.frontier",
    method: "POST",
    path: "/gateway/v1/computers/fact-sync/frontier",
    surface: "peer",
    purpose:
      "Retired at peer protocol 60, when the feed replaced it: an older computer is answered with the typed protocol refusal.",
  },
  {
    id: "computers.factSync.presence",
    method: "POST",
    path: "/gateway/v1/computers/fact-sync/presence",
    surface: "peer",
    purpose:
      "Retired at peer protocol 60, when the feed replaced it: an older computer is answered with the typed protocol refusal.",
  },
  {
    id: "computers.factSync.range",
    method: "POST",
    path: "/gateway/v1/computers/fact-sync/range",
    surface: "peer",
    purpose:
      "Retired at peer protocol 60, when the feed replaced it: an older computer is answered with the typed protocol refusal.",
  },
  {
    id: "computers.factSync.streams",
    method: "POST",
    path: "/gateway/v1/computers/fact-sync/streams",
    surface: "peer",
    purpose:
      "Retired at peer protocol 60, when the feed replaced it: an older computer is answered with the typed protocol refusal.",
  },
  {
    id: "computers.factSync.stream",
    method: "POST",
    path: "/gateway/v1/computers/fact-sync/stream",
    surface: "peer",
    purpose: "A paired computer streams an admitted Folder entry's content.",
  },
  {
    id: "computers.folderCapture",
    method: "POST",
    path: "/gateway/v1/computers/folder-capture",
    surface: "peer",
    purpose:
      "A Task starting on another computer asks the computer holding a person's folder to record it now.",
  },
  {
    id: "computers.folderCommits",
    method: "POST",
    path: "/gateway/v1/computers/folder-commits",
    surface: "peer",
    purpose:
      "A computer whose Task works in a person's folder asks the computer holding it which hosts its remotes are on and whose commits are made in it.",
  },
  {
    id: "computers.taskBranch",
    method: "POST",
    path: "/gateway/v1/computers/task-branch",
    surface: "peer",
    purpose:
      "A Task on another computer starts from or deletes a named line of a Folder kept here, or starts from or merges into the branch of a Task kept here.",
  },
  {
    id: "computers.journalCommand",
    method: "POST",
    path: "/gateway/v1/computers/journal-command",
    surface: "peer",
    purpose: "Journal command outbox delivery between paired computers.",
  },
  {
    id: "computers.pair.accept",
    method: "POST",
    path: "/gateway/v1/computers/pair/accept",
    surface: "peer",
    purpose:
      "A computer nobody has set up yet accepts the approval its provisioning computer signed.",
  },
  {
    id: "computers.pair.join",
    method: "POST",
    path: "/gateway/v1/computers/pair/join",
    surface: "peer",
    purpose: "A computer nobody has set up yet asks to join a fleet.",
  },
  {
    id: "computers.pair.joinStatus",
    method: "POST",
    path: "/gateway/v1/computers/pair/join/status",
    surface: "peer",
    purpose:
      "A computer nobody has set up yet completes its join once the person approved it.",
  },
  {
    id: "computers.pair.handover",
    method: "POST",
    path: "/gateway/v1/computers/pair/handover",
    surface: "peer",
    purpose:
      "A computer restored from a backup hands over a pairing of the computer it replaced, signed by that computer's key and its own.",
  },
  {
    id: "computers.pair.removed",
    method: "POST",
    path: "/gateway/v1/computers/pair/removed",
    surface: "peer",
    purpose: "A paired computer says it left the fleet.",
  },
  {
    id: "computers.pair.requests",
    method: "POST",
    path: "/gateway/v1/computers/pair/requests",
    surface: "peer",
    purpose:
      "A new computer asks to be paired, signed by the computer key it asks to have approved.",
  },
  {
    id: "computers.pair.status",
    method: "POST",
    path: "/gateway/v1/computers/pair/status",
    surface: "peer",
    purpose:
      "A new computer reads its pair request's status with a statement its computer key signed.",
  },
  {
    id: "computers.pointer.get",
    method: "GET",
    path: "/gateway/v1/computers/pointer",
    surface: "peer",
    purpose: "A paired computer reads this Gateway's pointer document.",
  },
  {
    id: "computers.pointer.post",
    method: "POST",
    path: "/gateway/v1/computers/pointer",
    surface: "peer",
    purpose: "A paired computer publishes its own Gateway pointer.",
  },
  {
    id: "computers.pointer.put",
    method: "PUT",
    path: "/gateway/v1/computers/pointer",
    surface: "peer",
    purpose: "A paired computer publishes its own Gateway pointer.",
  },
] as const satisfies ReadonlyArray<GatewayNonApiRoute>

export type GatewayNonApiRouteId = (typeof GATEWAY_NON_API_ROUTES)[number]["id"]
