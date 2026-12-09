import { Effect, Option } from "effect"
import { HttpServerResponse } from "effect/http"
import {
  type GatewayNonApiHandlers,
  type GatewayRouteInput,
  routeParameter,
} from "#outer/gateway/http/routes/context"
import { oauthCallbackResponse } from "#outer/gateway/http/routes/workspace/mcp"
import {
  OuterProviderOAuthSessionManager,
  type SignInForm,
} from "#outer/users/services/provider-oauth-session-manager"

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;")
}

const ended = () =>
  oauthCallbackResponse({
    tone: "error",
    title: "This sign-in has ended",
    description:
      "Return to Outer and start the sign-in again. You can close this window.",
    status: 404,
  })

function formHtml(form: SignInForm, host: string) {
  const fields = Object.entries(form.fields)
    .map(
      ([name, value]) =>
        `<input type="hidden" name="${escapeHtml(name)}" value="${escapeHtml(value)}" />`,
    )
    .join("\n      ")
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="color-scheme" content="light dark" />
  <meta name="referrer" content="no-referrer" />
  <title>Continuing to ${escapeHtml(host)}</title>
  <style>
    body { margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center; font-family: "Geist", ui-sans-serif, system-ui, -apple-system, sans-serif; text-align: center; }
    main { max-width: 440px; padding: 32px 20px; }
    p { color: GrayText; line-height: 1.5; }
    button { font: inherit; padding: 8px 16px; border-radius: 8px; border: 1px solid ButtonBorder; background: ButtonFace; color: ButtonText; cursor: pointer; }
  </style>
</head>
<body>
  <main>
    <form method="post" action="${escapeHtml(form.action)}">
      ${fields}
      <p>Outer is sending you to ${escapeHtml(host)} to finish this sign-in.</p>
      <button type="submit">Continue to ${escapeHtml(host)}</button>
    </form>
  </main>
  <script>document.forms[0].submit()</script>
</body>
</html>`
}

function sessions() {
  return Effect.serviceOption(OuterProviderOAuthSessionManager)
}

function openSignInForm(input: GatewayRouteInput) {
  return Effect.gen(function* () {
    const manager = yield* sessions()
    if (Option.isNone(manager)) return ended()
    const form = yield* manager.value.form(routeParameter(input, "loginId"))
    if (form === undefined) return ended()
    const action = new URL(form.action)
    if (action.protocol !== "https:") return ended()
    return HttpServerResponse.text(formHtml(form, action.host), {
      status: 200,
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "referrer-policy": "no-referrer",
      },
    })
  })
}

function finishSignInReturn(input: GatewayRouteInput) {
  return Effect.gen(function* () {
    const manager = yield* sessions()
    if (Option.isNone(manager)) return ended()
    const taken = yield* manager.value.returned({
      loginId: routeParameter(input, "loginId"),
      search: input.url.search,
    })
    if (!taken) return ended()
    return oauthCallbackResponse({
      tone: "success",
      title: "Back to Outer",
      description:
        "Outer has what it needs from this page. You can close this window and return to Outer.",
    })
  })
}

export const signInPageNonApiRoutes = {
  "signIn.form": openSignInForm,
  "signIn.return": finishSignInReturn,
} satisfies GatewayNonApiHandlers
