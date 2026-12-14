import fs from "node:fs"
import http from "node:http"
import https from "node:https"
import net from "node:net"
import { resolve } from "node:path"
import tls from "node:tls"
import { NodeFileSystem } from "@effect/platform-node"
import { outerClientViteConfig } from "@outer/ui-react/vite"
import { Effect, Schema } from "effect"
import { FileSystem } from "effect/FileSystem"
import { defineConfig, mergeConfig, type Plugin } from "vite"
import {
  loadWebRendererDevelopmentEnvironment,
  webRendererEnvironmentBoundary,
} from "./src/renderer-environment-boundary"

const localBootstrapSecret =
  process.env.OUTER_WEB_DEV_LOCAL_BOOTSTRAP_SECRET?.trim()
const localBootstrapProxyHeaders = localBootstrapSecret
  ? { "x-outer-local-bootstrap-secret": localBootstrapSecret }
  : undefined

const devGatewayTargetFile = process.env.OUTER_DESKTOP_STATE_ROOT?.trim()
  ? resolve(
      process.env.OUTER_DESKTOP_STATE_ROOT.trim(),
      "dev-gateway-target.json",
    )
  : undefined

const DevGatewayTargetSchema = Schema.Struct({
  url: Schema.String,
  remote: Schema.Boolean,
})

const readRemoteDevGatewayTarget = (): URL | undefined => {
  if (devGatewayTargetFile === undefined) return undefined
  try {
    const raw = fs.readFileSync(devGatewayTargetFile, "utf8")
    const parsed = Schema.decodeUnknownSync(DevGatewayTargetSchema)(
      JSON.parse(raw),
    )
    if (!parsed.remote || !URL.canParse(parsed.url)) return undefined
    return new URL(parsed.url)
  } catch {
    return undefined
  }
}

const isGatewayPath = (url: string | undefined): boolean =>
  url !== undefined &&
  (url.startsWith("/gateway") || url.startsWith("/__outer/web"))

const rewriteSetCookieForDevHttp = (header: string | Array<string>) => {
  const strip = (value: string) =>
    value.replace(/;\s*Secure\b/giu, "").replace(/;\s*Domain=[^;]*/giu, "")
  return Array.isArray(header) ? header.map(strip) : strip(header)
}

const outerDevRemoteProxyPlugin = (): Plugin => ({
  name: "outer-dev-remote-proxy",
  configureServer(server) {
    server.middlewares.use((req, res, next) => {
      if (!isGatewayPath(req.url)) return next()
      const target = readRemoteDevGatewayTarget()
      if (target === undefined) return next()
      const headers: http.OutgoingHttpHeaders = { ...req.headers }
      headers.host = target.host
      if (headers.origin !== undefined) headers.origin = target.origin
      if (headers.referer !== undefined) {
        try {
          const ref = new URL(headers.referer)
          headers.referer = `${target.origin}${ref.pathname}${ref.search}`
        } catch {
          delete headers.referer
        }
      }
      delete headers["x-outer-local-bootstrap-secret"]
      const requestOptions: https.RequestOptions = {
        protocol: target.protocol,
        hostname: target.hostname,
        port: target.port || (target.protocol === "https:" ? 443 : 80),
        method: req.method,
        path: req.url,
        headers,
        rejectUnauthorized: false,
      }
      const upstream = (
        target.protocol === "https:" ? https.request : http.request
      )(requestOptions, (upstreamRes) => {
        const responseHeaders: http.OutgoingHttpHeaders = {
          ...upstreamRes.headers,
        }
        if (responseHeaders["set-cookie"] !== undefined) {
          responseHeaders["set-cookie"] = rewriteSetCookieForDevHttp(
            responseHeaders["set-cookie"],
          )
        }
        res.writeHead(upstreamRes.statusCode ?? 502, responseHeaders)
        upstreamRes.pipe(res)
      })
      upstream.on("error", (error) => {
        if (!res.headersSent) {
          res.writeHead(502, { "content-type": "text/plain" })
        }
        res.end(`Remote dev gateway error: ${error.message}`)
      })
      res.on("close", () => {
        if (!res.writableEnded && !upstream.destroyed) upstream.destroy()
      })
      req.pipe(upstream)
    })

    server.httpServer?.prependListener("upgrade", (req, socket, head) => {
      if (!isGatewayPath(req.url)) return
      const target = readRemoteDevGatewayTarget()
      if (target === undefined) return
      const port = Number(
        target.port || (target.protocol === "https:" ? 443 : 80),
      )
      const upstream =
        target.protocol === "https:"
          ? tls.connect({
              host: target.hostname,
              port,
              servername: target.hostname,
              rejectUnauthorized: false,
            })
          : net.connect({ host: target.hostname, port })
      const connectEvent =
        target.protocol === "https:" ? "secureConnect" : "connect"
      upstream.on(connectEvent, () => {
        const lines = [`${req.method ?? "GET"} ${req.url} HTTP/1.1`]
        for (let i = 0; i < req.rawHeaders.length; i += 2) {
          const name = req.rawHeaders[i]
          const value = req.rawHeaders[i + 1]
          if (name === undefined || value === undefined) continue
          const lower = name.toLowerCase()
          if (lower === "x-outer-local-bootstrap-secret") continue
          if (lower === "host") lines.push(`Host: ${target.host}`)
          else if (lower === "origin") lines.push(`Origin: ${target.origin}`)
          else lines.push(`${name}: ${value}`)
        }
        upstream.write(`${lines.join("\r\n")}\r\n\r\n`)
        if (head.length > 0) upstream.write(head)
        upstream.pipe(socket)
        socket.pipe(upstream)
      })
      upstream.on("error", () => socket.destroy())
      socket.on("error", () => upstream.destroy())
    })
  },
})

const repositoryRoot = resolve(__dirname, "../..")
const developmentEnvDir = resolve(__dirname)
const rendererPublicConfigPath = resolve(
  __dirname,
  "../outer/renderer-public-config.json",
)

const loadRendererPublicConfigDocument = Effect.gen(function* () {
  const fileSystem = yield* FileSystem
  const source = yield* fileSystem.readFileString(rendererPublicConfigPath)
  return yield* Effect.try({
    try: () => Schema.decodeUnknownSync(Schema.Unknown)(JSON.parse(source)),
    catch: (cause) =>
      new Error(
        `Renderer public configuration ${rendererPublicConfigPath} is not JSON: ${String(cause)}`,
      ),
  })
}).pipe(Effect.provide(NodeFileSystem.layer))
const rendererPublicConfigDocument = await Effect.runPromise(
  loadRendererPublicConfigDocument,
)

export default defineConfig(({ command, mode }) => {
  const boundary = webRendererEnvironmentBoundary({
    command,
    defaultsDocument: rendererPublicConfigDocument,
    environment:
      command === "serve"
        ? loadWebRendererDevelopmentEnvironment({
            mode,
            envDir: developmentEnvDir,
          })
        : process.env,
  })
  return mergeConfig(
    outerClientViteConfig({
      dev: command === "serve",
      rootDir: repositoryRoot,
    }),
    {
      ...boundary.vite,
      server: {
        proxy: {
          "/gateway/v1/auth/setup/admin": {
            target:
              process.env.OUTER_WEB_DEV_GATEWAY_URL || "http://127.0.0.1:4040",
            changeOrigin: false,
            xfwd: true,
            headers: localBootstrapProxyHeaders,
          },
          "/gateway": {
            target:
              process.env.OUTER_WEB_DEV_GATEWAY_URL || "http://127.0.0.1:4040",
            changeOrigin: true,
            xfwd: true,
            ws: true,
          },
          "/__outer/web": {
            target:
              process.env.OUTER_WEB_DEV_GATEWAY_URL || "http://127.0.0.1:4040",
            changeOrigin: true,
            xfwd: true,
            headers: localBootstrapProxyHeaders,
          },
        },
      },
      base: command === "build" ? "./" : "/",
      worker: {
        format: "es",
      },
      plugins: [
        ...(command === "serve" ? [outerDevRemoteProxyPlugin()] : []),
        {
          name: "outer-web-csp-meta",
          apply: "build",
          transformIndexHtml(html) {
            const csp =
              "default-src 'self'; script-src 'self' 'wasm-unsafe-eval' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https: http:; media-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' ws: wss: https: http:; worker-src 'self' blob:; frame-src 'self' blob: http: https:; object-src 'none'; base-uri 'self'; form-action 'self'"
            return html.replace(
              '<meta charset="UTF-8" />',
              `<meta charset="UTF-8" />\n    <meta http-equiv="Content-Security-Policy" content="${csp}" />`,
            )
          },
        } satisfies Plugin,
        {
          name: "outer-renderer-public-config",
          generateBundle() {
            this.emitFile({
              type: "asset",
              fileName: "renderer-public-config.json",
              source: boundary.canonicalConfigText,
            })
          },
        } satisfies Plugin,
      ],
      resolve: {
        conditions: ["development"],
        dedupe: ["react", "react-dom"],
        alias: {
          "@": resolve(__dirname, "./src"),
        },
      },
    },
  )
})
