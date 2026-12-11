type GatewayUnauthenticatedHttpRoute = {
  readonly method: string
  readonly pathname?: string
  readonly pattern?: RegExp
  readonly description: string
}

const GATEWAY_UNAUTHENTICATED_HTTP_ROUTES = [
  {
    method: "GET",
    pathname: "/gateway/v1/lead/direct",
    description:
      "The direct channel handler consumes a single-use invitation before upgrading, then both members sign the channel handshake.",
  },
  {
    method: "GET",
    pathname: "/",
    description: "served web shell",
  },
  {
    method: "GET",
    pattern: /^\/assets(?:\/.*)?$/,
    description: "served web assets",
  },
  {
    method: "GET",
    pathname: "/gateway/health",
    description: "gateway liveness",
  },
  {
    method: "GET",
    pathname: "/gateway/version",
    description: "gateway version",
  },
  {
    method: "GET",
    pathname: "/gateway/ready",
    description: "gateway readiness",
  },
  {
    method: "GET",
    pathname: "/__outer/web/bootstrap",
    description: "web bootstrap route performs loopback-or-bearer gating",
  },
  {
    method: "POST",
    pathname: "/__outer/web/local-token/refresh",
    description: "local token refresh route performs loopback-or-bearer gating",
  },
  {
    method: "GET",
    pathname: "/__outer/desktop/client-live/selected-gateway",
    description:
      "Desktop selected-Gateway route performs loopback-or-bearer gating",
  },
  {
    method: "POST",
    pathname: "/__outer/web/client-live/sessions",
    description:
      "Web physical-session open from the Gateway's own origin, signed out until login",
  },
  {
    method: "GET",
    pattern: /^\/__outer\/web\/client-live\/sessions\/[^/]+\/events$/,
    description:
      "Web physical-session events stream to the holder of the session id",
  },
  {
    method: "POST",
    pattern:
      /^\/__outer\/web\/client-live\/sessions\/[^/]+\/(?:login|logout|pair)$/,
    description:
      "Web physical-session login checks the password, or a client pairing code, under the login rate limit",
  },
  {
    method: "DELETE",
    pattern: /^\/__outer\/web\/client-live\/sessions\/[^/]+$/,
    description: "Web physical-session release by the holder of the session id",
  },
  {
    method: "POST",
    pathname: "/__outer/server/shutdown",
    description: "shutdown route validates its launch token header",
  },
  {
    method: "POST",
    pathname: "/__outer/desktop/served-web-app",
    description:
      "this computer's desktop app turns the web app on or off on loopback with the Gateway's bootstrap secret",
  },
  {
    method: "POST",
    pathname: "/__outer/desktop/claims-release",
    description:
      "this computer's desktop app has the Gateway stop its running turns and release its claims before it sleeps, on loopback with the Gateway's bootstrap secret",
  },
  {
    method: "POST",
    pathname: "/__outer/desktop/claims-back",
    description:
      "this computer's desktop app tells the Gateway it woke, on loopback with the Gateway's bootstrap secret",
  },
  {
    method: "GET",
    pathname: "/__outer/desktop/network-option-proxies",
    description:
      "this computer's desktop app reads its network options' proxies on loopback with the Gateway's bootstrap secret",
  },
  {
    method: "GET",
    pattern: /^\/gateway\/v1\/plugin-images\/[^/]+$/,
    description: "product plugin image served by its own sha256",
  },
  {
    method: "GET",
    pattern: /^\/gateway\/v1\/message-file-playback\/[A-Za-z0-9_-]{43}$/,
    description:
      "a Task message's file played by a media element, reached only by the short-lived, unguessable ticket a person who may read the Task was given",
  },
  {
    method: "GET",
    pathname: "/gateway/v1/auth/setup",
    description: "auth setup status",
  },
  {
    method: "POST",
    pathname: "/gateway/v1/auth/login",
    description: "user login",
  },
  {
    method: "POST",
    pathname: "/gateway/v1/auth/signup",
    description: "self-service account signup",
  },
  {
    method: "POST",
    pathname: "/gateway/v1/auth/setup/admin",
    description: "first-admin bootstrap",
  },
  {
    method: "POST",
    pathname: "/gateway/v1/connectivity/handshake",
    description:
      "signed challenge proves one exact hosted gateway identity and location generation",
  },
  {
    method: "POST",
    pathname: "/gateway/v1/apps/pair",
    description: "app pairing request creation",
  },
  {
    method: "GET",
    pathname: "/gateway/v1/computers/addresses",
    description:
      "this computer's address list, which its computer key signs, so it carries its own proof",
  },
  {
    method: "GET",
    pathname: "/gateway/v1/computers/pair/info",
    description:
      "public computer key and address a new computer pins before it asks to join",
  },
  {
    method: "POST",
    pathname: "/gateway/v1/computers/pair/info",
    description:
      "the person a computer pairing code is for, which a new computer holding the code signs for; a wrong code counts as a wrong try",
  },
  {
    method: "POST",
    pathname: "/gateway/v1/computers/pair/requests",
    description:
      "new computer's pair request signed by the computer key it asks to have approved",
  },
  {
    method: "POST",
    pathname: "/gateway/v1/computers/pair/handover",
    description:
      "a restored computer's pairing handover, signed by the computer key the paired computer holds for it and by the restored computer's own",
  },
  {
    method: "POST",
    pathname: "/gateway/v1/computers/pair/status",
    description:
      "pair request status read by a statement signed with the requesting computer key",
  },
  {
    method: "POST",
    pathname: "/gateway/v1/computers/pair/release",
    description:
      "this computer's desktop app reports its Outer on loopback with the Gateway's bootstrap secret",
  },
  {
    method: "POST",
    pathname: "/gateway/v1/computers/pair/accept",
    description:
      "a computer nobody has set up yet accepts the approval its provisioning computer signed",
  },
  {
    method: "POST",
    pathname: "/gateway/v1/computers/pair/join",
    description:
      "a computer nobody has set up yet asks to join a fleet, as a signed-in person may",
  },
  {
    method: "POST",
    pathname: "/gateway/v1/computers/pair/join/status",
    description:
      "a computer nobody has set up yet completes its join once the person approved it",
  },
  {
    method: "POST",
    pathname: "/gateway/v1/apps/fleet-session/exchange",
    description:
      "fleet device proof or issuer-local managed credential exchange",
  },
  {
    method: "POST",
    pathname: "/gateway/v1/spaces/invites/redeem",
    description:
      "external person redeems a one-time shared Space invite code with their signed Outer identity",
  },
  {
    method: "POST",
    pathname: "/gateway/v1/rooms/session/exchange",
    description:
      "shared Space room member exchanges a signed Ed25519 room proof for a short-lived room token",
  },
  {
    method: "GET",
    pattern: /^\/gateway\/v1\/rooms\/[^/]+\/socket$/,
    description:
      "shared Space live room event socket authenticated by a one-time room socket ticket",
  },
  {
    method: "POST",
    pattern: /^\/gateway\/v1\/webhooks\/[^/]+(?:\/[^/]+)?$/,
    description: "public webhook ingress with endpoint secret",
  },
  {
    method: "GET",
    pattern: /^\/gateway\/v1\/mcp-oauth\/callback\/[^/]+\/[^/]+\/[^/]+$/,
    description: "MCP OAuth callback with provider state/code validation",
  },
  {
    method: "GET",
    pattern: /^\/gateway\/v1\/plugin-setup\/callback\/[^/]+\/[^/]+$/,
    description:
      "plugin setup callback, validated by the state the person's own setup start holds",
  },
  {
    method: "GET",
    pattern: /^\/gateway\/v1\/sign-in\/[^/]+\/(?:form|return)$/,
    description:
      "a running sign-in's browser pages, reached only by its unguessable sign-in id; the plugin checks the provider's state",
  },
] as const satisfies ReadonlyArray<GatewayUnauthenticatedHttpRoute>

function matchesUnauthenticatedHttpRoute(
  route: GatewayUnauthenticatedHttpRoute,
  pathname: string,
): boolean {
  if (route.pathname !== undefined) return route.pathname === pathname
  return route.pattern?.test(pathname) ?? false
}

export function isUnauthenticatedGatewayHttpRoute(input: {
  readonly method: string
  readonly pathname: string
}): boolean {
  const method = input.method.toUpperCase()
  if (method === "OPTIONS") return true
  return GATEWAY_UNAUTHENTICATED_HTTP_ROUTES.some(
    (route) =>
      route.method === method &&
      matchesUnauthenticatedHttpRoute(route, input.pathname),
  )
}

export type GatewayRateLimitBucket =
  | "app-pairing"
  | "auth-login"
  | "auth-management"
  | "computer-addresses"
  | "computer-pair-status"
  | "connectivity-handshake"
  | "local-bootstrap"
  | "pair-handover"
  | "runtime-lease"
  | "shared-space-invite"
  | "shared-space-session"
  | "shutdown"
  | "token-create-refresh"
  | "webhook-ingress"

const WEB_SESSION_LOGIN_PATTERN =
  /^\/__outer\/web\/client-live\/sessions\/[^/]+\/(?:login|pair)$/

export function rateLimitBucketForRequest(
  method: string,
  pathname: string,
): GatewayRateLimitBucket | null {
  if (
    method === "POST" &&
    (pathname === "/gateway/v1/auth/login" ||
      pathname === "/gateway/v1/auth/signup" ||
      pathname === "/gateway/v1/auth/setup/admin")
  ) {
    return "auth-login"
  }
  if (
    (method === "GET" || method === "POST") &&
    pathname === "/gateway/v1/auth/self-signup"
  ) {
    return "auth-management"
  }
  if (method === "POST" && pathname === "/gateway/v1/auth/invites") {
    return "auth-management"
  }
  if (method === "POST" && pathname === "/gateway/v1/auth/logout") {
    return "auth-management"
  }
  if (method === "POST" && WEB_SESSION_LOGIN_PATTERN.test(pathname)) {
    return "auth-login"
  }
  if (
    (method === "GET" && pathname === "/__outer/web/bootstrap") ||
    (method === "POST" && pathname === "/__outer/web/local-token/refresh") ||
    pathname === "/__outer/web/client-live/sessions" ||
    pathname.startsWith("/__outer/web/client-live/sessions/")
  ) {
    return "local-bootstrap"
  }
  if (
    method === "POST" &&
    (pathname === "/gateway/v1/internal/users/me/runtime/lease" ||
      pathname === "/gateway/v1/apps/runtime/lease")
  ) {
    return "runtime-lease"
  }
  if (
    method === "POST" &&
    (/^\/gateway\/v1\/internal\/users\/[^/]+\/auth\/tokens$/.test(pathname) ||
      pathname === "/gateway/v1/internal/users/me/auth/tokens/refresh")
  ) {
    return "token-create-refresh"
  }
  if (method === "POST" && pathname === "/gateway/v1/apps/pair") {
    return "app-pairing"
  }
  if (method === "POST" && pathname === "/gateway/v1/connectivity/handshake") {
    return "connectivity-handshake"
  }
  if (method === "POST" && pathname === "/__outer/server/shutdown") {
    return "shutdown"
  }
  if (method === "GET" && pathname === "/gateway/v1/computers/addresses") {
    return "computer-addresses"
  }
  if (method === "POST" && pathname === "/gateway/v1/computers/pair/handover") {
    return "pair-handover"
  }
  if (method === "POST" && pathname === "/gateway/v1/computers/pair/status") {
    return "computer-pair-status"
  }
  if (
    method === "POST" &&
    /^\/gateway\/v1\/webhooks\/[^/]+(?:\/[^/]+)?$/.test(pathname)
  ) {
    return "webhook-ingress"
  }
  if (method === "POST" && pathname === "/gateway/v1/spaces/invites/redeem") {
    return "shared-space-invite"
  }
  if (method === "POST" && pathname === "/gateway/v1/rooms/session/exchange") {
    return "shared-space-session"
  }
  return null
}
