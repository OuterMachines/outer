import { BunHttpServer, BunRuntime } from "@effect/platform-bun"
import {
  Config,
  Context,
  Effect,
  FileSystem,
  Layer,
  Path,
  Schema,
} from "effect"
import {
  HttpRouter,
  HttpServer,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http"
import * as NetAddress from "effect/net/NetAddress"
import * as BunServices from "@outer/utils/bun-services"

export interface LatestLink {
  readonly paths: ReadonlyArray<string>
  readonly manifest: string
  readonly extension: string
}

const UpdateManifest = Schema.Struct({
  files: Schema.Array(Schema.Struct({ url: Schema.String })),
})

export const startMockUpdateServer = (input: {
  readonly root: string
  readonly port: number
  readonly hostname?: string
  readonly latestLinks?: ReadonlyArray<LatestLink>
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* fs.makeDirectory(input.root, { recursive: true })
    const root = yield* fs.realPath(input.root)
    const outsideRoot = (file: string) => {
      const relative = path.relative(root, file)
      return (
        relative === "" ||
        relative === ".." ||
        relative.startsWith(`..${path.sep}`) ||
        path.isAbsolute(relative) ||
        relative.split(path.sep).some((segment) => segment.startsWith("."))
      )
    }
    const servedFile = (pathname: string) =>
      Effect.gen(function* () {
        const file = path.resolve(root, `.${pathname}`)
        if (outsideRoot(file)) return undefined
        const realFile = yield* fs.realPath(file)
        if (outsideRoot(realFile)) return undefined
        const stat = yield* fs.stat(realFile)
        if (stat.type !== "File") return undefined
        return { file: realFile, stat }
      })
    const latestLocation = (link: LatestLink) =>
      Effect.gen(function* () {
        const manifest = yield* fs
          .readFileString(path.join(root, link.manifest))
          .pipe(
            Effect.flatMap((text) => Effect.try(() => Bun.YAML.parse(text))),
            Effect.flatMap(Schema.decodeUnknownEffect(UpdateManifest)),
          )
        const name = manifest.files.find((entry) =>
          entry.url.endsWith(link.extension),
        )?.url
        if (name === undefined || name.includes("\0") || name.includes("\\"))
          return undefined
        const served = yield* servedFile(`/${name}`)
        if (served === undefined) return undefined
        return `/${path.relative(root, served.file).split(path.sep).map(encodeURIComponent).join("/")}`
      })
    const handler = Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest
      if (request.method !== "GET" && request.method !== "HEAD") {
        return HttpServerResponse.empty({
          status: 405,
          headers: { allow: "GET, HEAD" },
        })
      }
      const pathname = yield* Effect.try(() =>
        decodeURIComponent(request.url.split("?", 1)[0] ?? "/"),
      )
      if (pathname.includes("\0") || pathname.includes("\\")) {
        return HttpServerResponse.empty({ status: 404 })
      }
      const latest = input.latestLinks?.find((link) =>
        link.paths.includes(pathname),
      )
      if (latest !== undefined) {
        const location = yield* latestLocation(latest)
        return location === undefined
          ? HttpServerResponse.empty({ status: 404 })
          : HttpServerResponse.redirect(location, {
              headers: { "cache-control": "no-store" },
            })
      }
      const served = yield* servedFile(pathname)
      if (served === undefined) return HttpServerResponse.empty({ status: 404 })
      const response = yield* HttpServerResponse.file(served.file, {
        headers: { "cache-control": "no-store" },
      })
      return request.method === "HEAD"
        ? HttpServerResponse.setHeader(
            response,
            "content-length",
            served.stat.size.toString(),
          )
        : response
    }).pipe(
      Effect.catch(() =>
        Effect.succeed(HttpServerResponse.empty({ status: 404 })),
      ),
    )
    const context = yield* Layer.build(
      HttpRouter.serve(HttpRouter.add("*", "/*", handler), {
        disableLogger: true,
        disableListenLog: true,
      }).pipe(
        Layer.provideMerge(
          BunHttpServer.layer({
            hostname: input.hostname ?? "127.0.0.1",
            port: input.port,
          }),
        ),
      ),
    )
    const address = Context.get(context, HttpServer.HttpServer).address
    if (!NetAddress.isInetAddress(address))
      return yield* Effect.fail(
        new Error("The update server has no TCP address."),
      )
    return {
      url: `http://${input.hostname ?? "127.0.0.1"}:${address.port}/`,
      root,
    }
  })

if (import.meta.main) {
  BunRuntime.runMain(
    Effect.gen(function* () {
      const root = yield* Config.String(
        "OUTER_DESKTOP_MOCK_UPDATE_SERVER_ROOT",
      ).pipe(Config.withDefault("release-mock"))
      const port = yield* Config.Port(
        "OUTER_DESKTOP_MOCK_UPDATE_SERVER_PORT",
      ).pipe(Config.withDefault(3000))
      const server = yield* startMockUpdateServer({ root, port })
      yield* Effect.log(`Desktop update feed: ${server.url} (${server.root})`)
      return yield* Effect.never
    }).pipe(Effect.scoped, Effect.provide(BunServices.layer)),
  )
}
