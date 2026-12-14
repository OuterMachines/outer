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
    id: "desktop.claimsRelease",
    method: "POST",
    path: "/__outer/desktop/claims-release",
    surface: "server_control",
    purpose:
      "This computer's desktop app has the Gateway stop its running turns and release its claims on Tasks before the computer sleeps, over loopback with the Gateway's bootstrap secret.",
  },
  {
    id: "desktop.claimsBack",
    method: "POST",
    path: "/__outer/desktop/claims-back",
    surface: "server_control",
    purpose:
      "This computer's desktop app tells the Gateway the computer woke, so it claims Tasks again and carries on the turns it stopped, over loopback with the Gateway's bootstrap secret.",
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
    id: "computers.servedPorts",
    method: "POST",
    path: "/gateway/v1/computers/served-ports",
    surface: "peer",
    purpose:
      "Another computer of the same person asks the computer a Task thinks on what one of the Task's open ports is for a reader on another device: the address to open or connect to, or why it is closed or cannot be opened from there.",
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
    id: "computers.factSync.blob",
    method: "POST",
    path: "/gateway/v1/computers/fact-sync/blob",
    surface: "peer",
    purpose:
      "A paired computer pulls a message file, a plugin build file or a Folder bundle.",
  },
  {
    id: "lead.connection",
    method: "GET",
    path: "/gateway/v1/lead/connection",
    surface: "peer",
    purpose:
      "A computer of an owner holds one socket to that owner's lead, as a socket upgrade, over which it says hello, calls append, write, read and watch, and follows the owner's feed into its own copy.",
  },
  {
    id: "lead.direct",
    method: "GET",
    path: "/gateway/v1/lead/direct",
    surface: "peer",
    purpose:
      "An invited endpoint accepts a direct channel from a member using a single-use ticket and signed channel hello.",
  },
  {
    id: "lead.channel",
    method: "GET",
    path: "/gateway/v1/lead/channel",
    surface: "peer",
    purpose:
      "One leg of a byte channel between two computers of an owner, as a socket upgrade: the computer says hello with the ticket open or an invite gave it, or resumes with the token of its last welcome, and the lead joins it to the other leg and passes binary messages between them without reading them.",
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
    id: "computers.folderCapture",
    method: "POST",
    path: "/gateway/v1/computers/folder-capture",
    surface: "peer",
    purpose:
      "A Task starting on another computer asks the computer holding a person's folder to record it now.",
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
    purpose:
      "Refuse retired direct Journal command requests from older computers.",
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
  {
    id: "sharedSpaces.invites.redeem",
    method: "POST",
    path: "/gateway/v1/spaces/invites/redeem",
    surface: "peer",
    purpose:
      "An external person redeems a one-time shared Space invite code with their signed Outer identity and room public key.",
  },
  {
    id: "sharedSpaces.rooms.sessionExchange",
    method: "POST",
    path: "/gateway/v1/rooms/session/exchange",
    surface: "peer",
    purpose:
      "A shared Space guest exchanges a signed Ed25519 room proof for a short-lived room bearer token and optional socket ticket.",
  },
  {
    id: "sharedSpaces.rooms.summary",
    method: "GET",
    path: "/gateway/v1/rooms/{spaceId}/summary",
    surface: "peer",
    purpose:
      "A shared Space guest reads the live summary, display metadata, and current role of a shared Space room.",
  },
  {
    id: "sharedSpaces.rooms.resources",
    method: "GET",
    path: "/gateway/v1/rooms/{spaceId}/resources",
    surface: "peer",
    purpose:
      "A signed-in room member lists only the read-only Versioned Folder aliases the owner has explicitly shared.",
  },
  {
    id: "sharedSpaces.rooms.resources.read",
    method: "POST",
    path: "/gateway/v1/rooms/{spaceId}/resources/read",
    surface: "peer",
    purpose:
      "A room member reads one verified committed file under the current Space and provider grants.",
  },
  {
    id: "sharedSpaces.rooms.snapshots",
    method: "POST",
    path: "/gateway/v1/rooms/{spaceId}/snapshots",
    surface: "peer",
    purpose:
      "A shared Space guest projects a thread snapshot strictly scoped to that shared Space.",
  },
  {
    id: "sharedSpaces.rooms.startedRuns",
    method: "POST",
    path: "/gateway/v1/rooms/{spaceId}/started-runs",
    surface: "peer",
    purpose:
      "A shared Space guest reads started Task runs strictly scoped to that shared Space.",
  },
  {
    id: "sharedSpaces.rooms.askAnswers",
    method: "POST",
    path: "/gateway/v1/rooms/{spaceId}/ask-answers",
    surface: "peer",
    purpose:
      "A shared Space contributor answers a pending question inside that shared Space.",
  },
  {
    id: "sharedSpaces.rooms.turns",
    method: "POST",
    path: "/gateway/v1/rooms/{spaceId}/turns",
    surface: "peer",
    purpose:
      "A shared Space contributor posts a turn into the shared Space conversation or one of its Tasks.",
  },
  {
    id: "sharedSpaces.rooms.tasks.create",
    method: "POST",
    path: "/gateway/v1/rooms/{spaceId}/tasks",
    surface: "peer",
    purpose:
      "A shared Space contributor creates a Task inside that shared Space.",
  },
  {
    id: "sharedSpaces.rooms.tasks.views",
    method: "POST",
    path: "/gateway/v1/rooms/{spaceId}/tasks/views",
    surface: "peer",
    purpose:
      "A shared Space guest reads views of Tasks belonging to that shared Space.",
  },
  {
    id: "sharedSpaces.rooms.tasks.get",
    method: "GET",
    path: "/gateway/v1/rooms/{spaceId}/tasks/{taskId}",
    surface: "peer",
    purpose:
      "A shared Space guest reads a single Task belonging to that shared Space.",
  },
  {
    id: "sharedSpaces.rooms.tasks.transcript",
    method: "GET",
    path: "/gateway/v1/rooms/{spaceId}/tasks/{taskId}/transcript",
    surface: "peer",
    purpose:
      "A shared Space guest reads the conversation transcript of a Task belonging to that shared Space.",
  },
  {
    id: "sharedSpaces.rooms.tasks.outputs",
    method: "GET",
    path: "/gateway/v1/rooms/{spaceId}/tasks/{taskId}/outputs",
    surface: "peer",
    purpose:
      "A shared Space guest reads the outputs of a Task belonging to that shared Space.",
  },
  {
    id: "sharedSpaces.rooms.tasks.attempts",
    method: "GET",
    path: "/gateway/v1/rooms/{spaceId}/tasks/{taskId}/attempts",
    surface: "peer",
    purpose:
      "A shared Space guest reads the attempts of a Task belonging to that shared Space.",
  },
  {
    id: "sharedSpaces.rooms.tasks.verb",
    method: "POST",
    path: "/gateway/v1/rooms/{spaceId}/tasks/{taskId}/{action}",
    surface: "peer",
    purpose:
      "A shared Space contributor sends a turn, stop, cancel, or settle command to a Task belonging to that shared Space.",
  },
  {
    id: "sharedSpaces.rooms.leave",
    method: "POST",
    path: "/gateway/v1/rooms/{spaceId}/leave",
    surface: "peer",
    purpose: "A shared Space guest voluntarily leaves the shared Space room.",
  },
  {
    id: "sharedSpaces.rooms.socket",
    method: "GET",
    path: "/gateway/v1/rooms/{spaceId}/socket",
    surface: "peer",
    purpose:
      "Live room event WebSocket for a shared Space guest, authenticated by a one-time room socket ticket.",
  },
] as const satisfies ReadonlyArray<GatewayNonApiRoute>

export type GatewayNonApiRouteId = (typeof GATEWAY_NON_API_ROUTES)[number]["id"]
