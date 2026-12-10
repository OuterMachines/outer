import { resolve } from "node:path"
import { outerClientViteConfig } from "@outer/ui-react/vite"
import { defineConfig, mergeConfig } from "vite"

const entryRoot = resolve(__dirname)
const repositoryRoot = resolve(__dirname, "../../..")

const requiredEnvironment = (name: string): string => {
  const value = process.env[name]?.trim()
  if (value === undefined || value.length === 0) {
    throw new Error(`The live Task View Vite config requires ${name}.`)
  }
  return value
}

export default defineConfig(({ command }) => {
  const gatewayUrl = requiredEnvironment("OUTER_WEB_DEV_GATEWAY_URL")
  const localBootstrapSecret = requiredEnvironment(
    "OUTER_WEB_DEV_LOCAL_BOOTSTRAP_SECRET",
  )
  const proxy = {
    "/gateway": {
      target: gatewayUrl,
      changeOrigin: true,
      xfwd: true,
      ws: true,
    },
    "/__outer/web": {
      target: gatewayUrl,
      changeOrigin: true,
      xfwd: true,
      headers: {
        "x-outer-local-bootstrap-secret": localBootstrapSecret,
      },
    },
  }

  return mergeConfig(
    outerClientViteConfig({
      dev: command === "serve",
      rootDir: repositoryRoot,
    }),
    {
      base: command === "build" ? "./" : "/",
      build: {
        emptyOutDir: true,
        outDir: resolve(__dirname, "../dist/client-live-root-view"),
        rollupOptions: {
          input: resolve(__dirname, "index.html"),
        },
      },
      preview: { proxy },
      resolve: {
        alias: {
          "@": resolve(__dirname, "../src"),
        },
        conditions: ["development"],
        dedupe: ["react", "react-dom"],
      },
      root: entryRoot,
      server: { proxy },
    },
  )
})
