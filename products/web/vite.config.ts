import { resolve } from "node:path"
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
