import { issueFleetRuntimeLease } from "#outer/gateway/http/fleet-runtime-session"
import { RuntimeCommandService } from "@outer/gate"
import { GATEWAY_RUNTIME_NOT_READY_CODE } from "@outer/gate/contracts/gateway-error"
import { Effect, Schema } from "effect"
import { HttpServerResponse } from "effect/http"
import {
  headersFor,
  notReady,
  ok,
  readJsonBody,
  unauthorized,
} from "#outer/gateway/http/responses"
import { RuntimeLeaseRequestSchema } from "#outer/gateway/http/schemas"
import { startRuntimeForLease } from "#outer/gateway/http/runtime-lease-readiness"
import type {
  GatewayNonApiHandlers,
  GatewayOperationHandlers,
  GatewayRouteContext,
} from "#outer/gateway/http/routes/context"

const REACT_RUNTIME_MODULE = [
  "const runtime = globalThis.__OUTER_PLUGIN_UI_RUNTIME__;",
  'if (!runtime?.react) throw new Error("Plugin UI React runtime is unavailable.");',
  "const React = runtime.react;",
  "export default React;",
  "export const { Children, Component, Fragment, Profiler, PureComponent, StrictMode, Suspense, cloneElement, createContext, createElement, createRef, forwardRef, isValidElement, lazy, memo, startTransition, use, useActionState, useCallback, useContext, useDebugValue, useDeferredValue, useEffect, useId, useImperativeHandle, useInsertionEffect, useLayoutEffect, useMemo, useOptimistic, useReducer, useRef, useState, useSyncExternalStore, useTransition, version } = React;",
  "",
].join("\n")

const JSX_RUNTIME_MODULE = [
  "const runtime = globalThis.__OUTER_PLUGIN_UI_RUNTIME__;",
  'if (!runtime?.jsxRuntime) throw new Error("Plugin UI JSX runtime is unavailable.");',
  "export const Fragment = runtime.jsxRuntime.Fragment;",
  "export const jsx = runtime.jsxRuntime.jsx;",
  "export const jsxs = runtime.jsxRuntime.jsxs;",
  "const __jsxDEV = runtime.jsxDevRuntime?.jsxDEV ?? runtime.jsxRuntime.jsxDEV ?? ((type, props, key, isStaticChildren) => (isStaticChildren ? runtime.jsxRuntime.jsxs : runtime.jsxRuntime.jsx)(type, props, key));",
  "export { __jsxDEV as jsxDEV };",
  "",
].join("\n")

const PLUGIN_UI_HIGHLIGHT_MODULE = [
  "const runtime = globalThis.__OUTER_PLUGIN_UI_RUNTIME__;",
  'if (!runtime?.pluginUi?.highlightCodeToHtml) throw new Error("Plugin UI highlight runtime is unavailable.");',
  "export const highlightCodeToHtml = runtime.pluginUi.highlightCodeToHtml;",
  "",
].join("\n")

function javascriptModule(context: GatewayRouteContext, source: string) {
  return HttpServerResponse.text(source, {
    headers: {
      ...headersFor(context.request, context.options),
      "content-type": "text/javascript; charset=utf-8",
      "cache-control": "no-store",
    },
  })
}

function readAppRuntime(context: GatewayRouteContext) {
  const { options, request } = context
  return Effect.gen(function* () {
    const runtime = yield* RuntimeCommandService
    const current = yield* runtime.status()
    const status = current.ready
      ? current
      : yield* startRuntimeForLease(current.personId).pipe(
          Effect.andThen(runtime.status()),
        )
    if (!status.ready) {
      return notReady(request, options, {
        code: GATEWAY_RUNTIME_NOT_READY_CODE,
        message: "User runtime is not ready",
        details: { runtime: status },
      })
    }
    return ok(request, options, { runtime: status })
  })
}

function leaseAppRuntime(context: GatewayRouteContext) {
  const { options, request } = context
  return Effect.gen(function* () {
    const body = yield* readJsonBody(request)
    const input = yield* Schema.decodeUnknownEffect(RuntimeLeaseRequestSchema)(
      body,
    ).pipe(Effect.catch(() => Effect.succeed({ clientKind: "app" })))
    if (!context.auth?.fleetSession)
      return unauthorized(request, options, "A fleet session is required")
    return yield* issueFleetRuntimeLease(context, input)
  })
}

export const publicAppRuntimeOperations = {
  "apps.runtime.ready": readAppRuntime,
  "apps.runtime.lease": leaseAppRuntime,
} satisfies GatewayOperationHandlers

export const publicAppRuntimeNonApiRoutes = {
  "apps.pluginsRuntime.react": (input) =>
    Effect.succeed(javascriptModule(input, REACT_RUNTIME_MODULE)),
  "apps.pluginsRuntime.reactJsxRuntime": (input) =>
    Effect.succeed(javascriptModule(input, JSX_RUNTIME_MODULE)),
  "apps.pluginsRuntime.pluginUiHighlight": (input) =>
    Effect.succeed(javascriptModule(input, PLUGIN_UI_HIGHLIGHT_MODULE)),
} satisfies GatewayNonApiHandlers
