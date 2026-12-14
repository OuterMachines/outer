import { managedWebAppDenial } from "@outer/gate/contracts/managed-policy"
import { ManagedPolicy } from "#outer/managed-policy/managed-policy"
import { localTokenAuthError } from "#outer/gateway/http/routes/core"
import {
  composedGatewayModule,
  gatewayServiceStack,
} from "#outer/gateway/service-stack"
import { requestUrl } from "@outer/gate/http"
import { BunFileSystem, BunPath } from "@effect/platform-bun"
import { Context, Effect, Layer, Option, Ref } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import {
  HttpRouter,
  type HttpServerRequest,
  HttpServerResponse,
} from "effect/http"
import {
  currentEmbeddedWebShell,
  readVerifiedEmbeddedWebAsset,
} from "#outer/runtime-executable/embedded-web-assets"

const OUTER_SERVED_WEB_APP_ROOT_ENV = "OUTER_SERVED_WEB_APP_ROOT"
const OUTER_SERVE_WEB_APP_ENV = "OUTER_SERVE_WEB_APP"

type ServedWebAppApi = {
  readonly serve: (
    request: HttpServerRequest.HttpServerRequest,
  ) => Effect.Effect<HttpServerResponse.HttpServerResponse>
  readonly serving: Effect.Effect<boolean>
  readonly setServing: (serving: boolean) => Effect.Effect<void>
}

export class ServedWebApp extends Context.Service<
  ServedWebApp,
  ServedWebAppApi
>()("@outer/distro/ServedWebApp") {}

function contentTypeForPath(path: Path, filePath: string): string {
  const extension = path.extname(filePath).toLowerCase()
  switch (extension) {
    case ".avif":
      return "image/avif"
    case ".css":
      return "text/css; charset=utf-8"
    case ".gif":
      return "image/gif"
    case ".html":
      return "text/html; charset=utf-8"
    case ".ico":
      return "image/x-icon"
    case ".jpeg":
    case ".jpg":
      return "image/jpeg"
    case ".js":
    case ".mjs":
      return "text/javascript; charset=utf-8"
    case ".json":
      return "application/json; charset=utf-8"
    case ".mp3":
      return "audio/mpeg"
    case ".mp4":
      return "video/mp4"
    case ".png":
      return "image/png"
    case ".svg":
      return "image/svg+xml"
    case ".ttf":
      return "font/ttf"
    case ".wasm":
      return "application/wasm"
    case ".wav":
      return "audio/wav"
    case ".webm":
      return "video/webm"
    case ".webp":
      return "image/webp"
    case ".woff":
      return "font/woff"
    case ".woff2":
      return "font/woff2"
    default:
      return "application/octet-stream"
  }
}

function servedWebAppPathWithPath(
  path: Path,
  input: {
    readonly root: string
    readonly pathname: string
  },
): string | null {
  if (input.pathname === "/") {
    return path.join(input.root, "index.html")
  }
  if (!input.pathname.startsWith("/assets/")) {
    return null
  }

  let decodedPathname: string
  try {
    decodedPathname = decodeURIComponent(input.pathname)
  } catch {
    return null
  }

  const relativePath = decodedPathname.replace(/^\/+/, "")
  const resolved = path.resolve(input.root, relativePath)
  const assetsRoot = path.resolve(input.root, "assets")
  if (
    resolved !== assetsRoot &&
    !resolved.startsWith(`${assetsRoot}${path.sep}`)
  ) {
    return null
  }
  return resolved
}

function resolvedServedWebAppRoot(input: {
  readonly fileSystem: FileSystem
  readonly path: Path
  readonly root: string
}) {
  const resolvedRoot = input.path.resolve(input.root)
  return input.fileSystem
    .exists(input.path.join(resolvedRoot, "index.html"))
    .pipe(
      Effect.catch(() => Effect.succeed(false)),
      Effect.map((exists) => (exists ? resolvedRoot : null)),
    )
}

function serveServedWebApp(input: {
  readonly fileSystem: FileSystem
  readonly path: Path
  readonly request: HttpServerRequest.HttpServerRequest
  readonly root: string
}) {
  return Effect.gen(function* () {
    const root = yield* resolvedServedWebAppRoot(input)
    if (!root) return HttpServerResponse.empty({ status: 404 })

    const url = requestUrl(input.request)
    const filePath = servedWebAppPathWithPath(input.path, {
      root,
      pathname: url.pathname,
    })
    if (!filePath || !(yield* input.fileSystem.exists(filePath))) {
      return HttpServerResponse.empty({ status: 404 })
    }

    return HttpServerResponse.uint8Array(
      yield* input.fileSystem.readFile(filePath),
      {
        headers: {
          "cache-control":
            url.pathname === "/" ? "no-store" : "public, max-age=31536000",
        },
        contentType: contentTypeForPath(input.path, filePath),
      },
    )
  }).pipe(
    Effect.catch(() =>
      Effect.succeed(HttpServerResponse.empty({ status: 404 })),
    ),
  )
}

function embeddedWebAssetRoute(pathname: string): string | null {
  if (pathname === "/") {
    return "/index.html"
  }
  if (!pathname.startsWith("/assets/")) return null
  try {
    const decoded = decodeURIComponent(pathname)
    return decoded.includes("..") || decoded.includes("\\") ? null : decoded
  } catch {
    return null
  }
}

function serveEmbeddedWebApp(
  request: HttpServerRequest.HttpServerRequest,
): Effect.Effect<HttpServerResponse.HttpServerResponse> {
  return Effect.gen(function* () {
    const path = yield* Path
    const url = requestUrl(request)
    const routePath = embeddedWebAssetRoute(url.pathname)
    if (!routePath) return HttpServerResponse.empty({ status: 404 })
    const registration = currentEmbeddedWebShell()
    if (
      !registration ||
      !registration.manifest.assets.some(
        (asset) => asset.routePath === routePath,
      )
    ) {
      return HttpServerResponse.empty({ status: 404 })
    }
    const webShellCsp =
      "default-src 'self'; script-src 'self' 'wasm-unsafe-eval' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https: http:; media-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' ws: wss: https: http:; worker-src 'self' blob:; frame-src 'self' blob: http: https:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'"
    return HttpServerResponse.uint8Array(
      yield* readVerifiedEmbeddedWebAsset(routePath),
      {
        headers:
          routePath === "/index.html"
            ? {
                "cache-control": "no-store",
                "content-security-policy": webShellCsp,
                "x-frame-options": "DENY",
                "x-content-type-options": "nosniff",
              }
            : {
                "cache-control": "public, max-age=31536000, immutable",
                "x-content-type-options": "nosniff",
              },
        contentType: contentTypeForPath(path, routePath),
      },
    )
  }).pipe(Effect.provide(BunPath.layer), Effect.orDie)
}

function servingAtStart(): boolean {
  return process.env[OUTER_SERVE_WEB_APP_ENV]?.trim() !== "false"
}

function servedWebAppService(
  serve: ServedWebAppApi["serve"],
): Effect.Effect<ServedWebAppApi> {
  return Ref.make(servingAtStart()).pipe(
    Effect.map((serving) =>
      ServedWebApp.of({
        serve,
        serving: Ref.get(serving),
        setServing: (next) => Ref.set(serving, next),
      }),
    ),
  )
}

function servedWebAppLayerFromConfig(input: { readonly root: string }) {
  const serviceLayer = Layer.effect(
    ServedWebApp,
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem
      const path = yield* Path
      return yield* servedWebAppService((request) =>
        serveServedWebApp({
          fileSystem,
          path,
          request,
          root: input.root,
        }),
      )
    }),
  )
  return serviceLayer.pipe(
    Layer.provide(Layer.mergeAll(BunFileSystem.layer, BunPath.layer)),
  )
}

const servedWebAppLayerFromEmbedded = Layer.effect(
  ServedWebApp,
  servedWebAppService(serveEmbeddedWebApp),
)

function configuredServedWebAppRoot(): string | null {
  const configured = process.env[OUTER_SERVED_WEB_APP_ROOT_ENV]?.trim()
  return configured || null
}

export const managedWebAppRefusalMessage = Effect.gen(function* () {
  const managed = yield* Effect.serviceOption(ManagedPolicy)
  if (Option.isNone(managed)) return undefined
  const { policy } = yield* managed.value.forGateway
  return policy === null ? undefined : managedWebAppDenial(policy)
})

function notServed(request: HttpServerRequest.HttpServerRequest) {
  return HttpServerResponse.jsonUnsafe(
    {
      _tag: "OuterNotFoundError",
      name: "OuterNotFoundError",
      data: {
        message: `No gateway route is registered for ${request.method} ${requestUrl(request).pathname}.`,
      },
    },
    { status: 404 },
  )
}

function answerServedWebAppRequest(
  request: HttpServerRequest.HttpServerRequest,
) {
  return Effect.gen(function* () {
    const servedWebApp = yield* ServedWebApp
    if (localTokenAuthError({ request, auth: null }) === null)
      return yield* servedWebApp.serve(request)
    const denied = yield* managedWebAppRefusalMessage
    if (denied !== undefined)
      return HttpServerResponse.text(denied, { status: 403 })
    if (!(yield* servedWebApp.serving)) return notServed(request)
    return yield* servedWebApp.serve(request)
  })
}

const servedWebAppModule = <E, RIn>(layer: Layer.Layer<ServedWebApp, E, RIn>) =>
  composedGatewayModule(
    {
      id: "served-web-app",
      displayName: "Served Web App",
      transportRoutes: [
        {
          id: "served-web-app:root",
          kind: "static",
          layer: HttpRouter.add("GET", "/", answerServedWebAppRequest),
        },
        {
          id: "served-web-app:assets",
          kind: "static",
          layer: HttpRouter.add("GET", "/assets/*", answerServedWebAppRequest),
        },
      ],
    },
    gatewayServiceStack().with({ id: "service:served-web-app", layer }),
  )

export function outerServedWebApp(
  input: { readonly root?: string | null } = {},
) {
  if (currentEmbeddedWebShell())
    return servedWebAppModule(servedWebAppLayerFromEmbedded)
  const root =
    input.root === undefined ? configuredServedWebAppRoot() : input.root?.trim()
  return root ? servedWebAppModule(servedWebAppLayerFromConfig({ root })) : null
}
