import { Effect, Option } from "effect"
import { RemoteMcpFetch } from "#outer/mcp/remote-mcp-fetch"
import { OuterMcpRuntime } from "#outer/apps/mcp-runtime"
import { HttpServerResponse } from "effect/http"
import { SpaceSecrets } from "#outer/credentials/space-secrets"
import {
  custodyMcpOAuthSessions,
  finishMcpOAuthCallback,
} from "#outer/mcp/oauth-store"
import { invalidateMcpRunPreflightCache } from "#outer/runtime/services/mcp-run-preflight"
import { OUTER_LOGO_PNG_DATA_URI } from "#outer/gateway/http/outer-logo-data-uri"
import {
  type GatewayNonApiHandlers,
  type GatewayRouteInput,
  routeParameter,
} from "#outer/gateway/http/routes/context"

export function requestOrigin(url: URL): string {
  return `${url.protocol}//${url.host}`
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;")
}

type OAuthCallbackTone = "success" | "error"

const BADGE_ICONS = {
  success:
    '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 8.5l3 3 6-7"/></svg>',
  error:
    '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M8 3.5v5.5"/><path d="M8 12.5h.01"/></svg>',
} satisfies Record<OAuthCallbackTone, string>

function mcpOAuthCallbackHtml(input: {
  readonly tone: OAuthCallbackTone
  readonly title: string
  readonly description: string
  readonly detail?: string
}): string {
  const detailHtml = input.detail
    ? `<div class="detail"><span class="detail-label">Details</span><code>${escapeHtml(input.detail)}</code></div>`
    : ""
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="color-scheme" content="light dark" />
  <title>${escapeHtml(input.title)}</title>
<style>
    :root {
      --canvas: oklch(100% 0 0);
      --foreground: oklch(0% 0 0);
      --foreground-muted: oklch(25% 0 0);
      --foreground-subtle: oklch(38% 0 0);
      --positive: oklch(65.2% 0.145 151.1);
      --critical: oklch(65.21% 0.1703 24.3);
      --font-ui: "Geist", ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
      --font-code: "Geist Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace;
      color-scheme: light dark;
    }
    @media (prefers-color-scheme: dark) {
      :root {
        --canvas: oklch(12% 0 0);
        --foreground: oklch(94% 0 0);
        --foreground-muted: oklch(85% 0 0);
        --foreground-subtle: oklch(72% 0 0);
      }
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 32px 20px;
      background: var(--canvas);
      color: var(--foreground);
      font-family: var(--font-ui);
      text-align: center;
      -webkit-font-smoothing: antialiased;
      text-rendering: optimizeLegibility;
    }
    main {
      width: 100%;
      max-width: 440px;
      display: flex;
      flex-direction: column;
      align-items: center;
      animation: appear 320ms cubic-bezier(0.16, 1, 0.3, 1) both;
    }
    .mark {
      position: relative;
      width: 72px;
      height: 72px;
      margin-bottom: 28px;
    }
    .logo {
      display: block;
      width: 100%;
      height: 100%;
      background: var(--foreground);
      -webkit-mask: url("${OUTER_LOGO_PNG_DATA_URI}") center / contain no-repeat;
      mask: url("${OUTER_LOGO_PNG_DATA_URI}") center / contain no-repeat;
    }
    .badge {
      position: absolute;
      right: -2px;
      bottom: -2px;
      display: flex;
      align-items: center;
      justify-content: center;
      width: 26px;
      height: 26px;
      border-radius: 50%;
      color: oklch(100% 0 0);
      box-shadow: 0 0 0 3px var(--canvas);
      animation: pop 360ms cubic-bezier(0.34, 1.56, 0.64, 1) 160ms both;
    }
    [data-state="success"] .badge { background: var(--positive); }
    [data-state="error"] .badge { background: var(--critical); }
    h1 {
      margin: 0;
      font-size: 22px;
      line-height: 30px;
      font-weight: 600;
      letter-spacing: -0.4px;
    }
    p {
      margin: 8px 0 0;
      font-size: 14px;
      line-height: 22px;
      color: var(--foreground-subtle);
      text-wrap: pretty;
    }
    .detail {
      width: 100%;
      margin-top: 24px;
      padding: 12px 14px;
      border: 1px solid color-mix(in srgb, var(--critical) 28%, transparent);
      border-radius: 10px;
      background: color-mix(in srgb, var(--critical) 7%, transparent);
      text-align: left;
    }
    .detail-label {
      display: block;
      margin-bottom: 4px;
      font-size: 12px;
      line-height: 16px;
      font-weight: 600;
      color: var(--foreground-subtle);
    }
    .detail code {
      display: block;
      font-family: var(--font-code);
      font-size: 12px;
      line-height: 18px;
      color: var(--foreground-muted);
      white-space: pre-wrap;
      overflow-wrap: anywhere;
    }
    @keyframes appear {
      from { opacity: 0; transform: translateY(8px); }
      to { opacity: 1; transform: translateY(0); }
    }
    @keyframes pop {
      from { opacity: 0; transform: scale(0.4); }
      to { opacity: 1; transform: scale(1); }
    }
    @media (prefers-reduced-motion: reduce) {
      main, .badge { animation: none; }
    }
    @media (forced-colors: active) {
      .logo { background: CanvasText; }
      .badge { background: CanvasText; color: Canvas; box-shadow: none; }
      .detail { border-color: CanvasText; }
    }
</style>
</head>
<body>
  <main data-state="${input.tone}">
    <div class="mark">
      <span class="logo" role="img" aria-label="Outer"></span>
      <span class="badge" aria-hidden="true">${BADGE_ICONS[input.tone]}</span>
    </div>
    <h1>${escapeHtml(input.title)}</h1>
    <p>${escapeHtml(input.description)}</p>
    ${detailHtml}
  </main>
</body>
</html>`
}

export function oauthCallbackResponse(input: {
  readonly tone: OAuthCallbackTone
  readonly title: string
  readonly description: string
  readonly detail?: string
  readonly status?: number
}) {
  return HttpServerResponse.text(mcpOAuthCallbackHtml(input), {
    status: input.status ?? 200,
    headers: { "content-type": "text/html; charset=utf-8" },
  })
}

function finishOAuthCallback(input: GatewayRouteInput) {
  const { url } = input
  return Effect.gen(function* () {
    const personId = routeParameter(input, "personId")
    const serverId = routeParameter(input, "serverId")
    const spaceId = routeParameter(input, "spaceId")
    const authorizationCode = url.searchParams.get("code") ?? ""
    const state = url.searchParams.get("state") ?? ""
    const authorizationError = url.searchParams.get("error") ?? ""
    const authorizationErrorDescription =
      url.searchParams.get("error_description") ?? ""
    if (authorizationError === "access_denied") {
      return oauthCallbackResponse({
        tone: "error",
        title: "Connection cancelled",
        description:
          "Outer was not given access. Return to Outer and connect again when you're ready.",
        detail: authorizationErrorDescription || undefined,
        status: 400,
      })
    }
    if (authorizationError) {
      return oauthCallbackResponse({
        tone: "error",
        title: "Connection failed",
        description:
          "The service did not finish signing in. Return to Outer and try connecting again.",
        detail: authorizationErrorDescription
          ? `${authorizationErrorDescription} (${authorizationError})`
          : authorizationError,
        status: 400,
      })
    }
    if (!authorizationCode || !state) {
      return oauthCallbackResponse({
        tone: "error",
        title: "Connection failed",
        description:
          "The sign-in came back without an authorization code. Return to Outer and try connecting again.",
        status: 400,
      })
    }
    const result = yield* Effect.match(
      finishMcpOAuthCallback({
        sessions: custodyMcpOAuthSessions(yield* SpaceSecrets),
        spaceId,
        serverId,
        authorizationCode,
        state,
        iss: url.searchParams.get("iss") ?? undefined,
        fetch: Option.getOrUndefined(
          yield* Effect.serviceOption(RemoteMcpFetch),
        )?.fetch,
      }),
      {
        onFailure: (error) => ({ _tag: "Failure" as const, error }),
        onSuccess: () => ({ _tag: "Success" as const }),
      },
    )
    if (result._tag === "Failure") {
      console.warn(
        `MCP OAuth callback failed for server "${serverId}": ${result.error.message}`,
      )
      return oauthCallbackResponse({
        tone: "error",
        title: "Connection failed",
        description: "Return to Outer and try connecting again.",
        detail: result.error.message,
        status: 400,
      })
    }
    yield* invalidateMcpRunPreflightCache({ personId })
    const runtime = yield* Effect.serviceOption(OuterMcpRuntime)
    if (Option.isSome(runtime))
      yield* runtime.value.reconnectSignedIn({ personId, serverId })
    return oauthCallbackResponse({
      tone: "success",
      title: "Connected to Outer",
      description: "You can close this window and return to Outer.",
    })
  })
}

export const mcpNonApiRoutes = {
  "mcp.oauthCallback": finishOAuthCallback,
} satisfies GatewayNonApiHandlers
