import { readOnboardingRuntimeIds } from "@outer/product-outer/onboarding-runtime-discovery"
import { resolve } from "node:path"
import { outerClientViteConfig } from "@outer/ui-react/vite"
import { defineConfig } from "electron-vite"
import { mergeConfig } from "vite"

const repositoryRoot = resolve(__dirname, "../../..")
const productRoot = resolve(__dirname, "..")
const rendererRoot = resolve(__dirname, "renderer")
const fixtureOutputRoot = resolve(__dirname, "../out/client-fixture")
const aliases = {
  "@": resolve(productRoot, "src"),
  "@main": resolve(productRoot, "src/main"),
  "#desktop-app-icon?asset": `${resolve(
    repositoryRoot,
    "products/desktop/assets/app-icons/icons/512x512.png",
  )}?asset`,
}

export default defineConfig(async ({ command }) => ({
  main: {
    resolve: { alias: aliases, conditions: ["development"] },
    ssr: { resolve: { conditions: ["development"] } },
    build: {
      emptyOutDir: true,
      outDir: resolve(fixtureOutputRoot, "main"),
      externalizeDeps: {
        exclude: ["@outer/client", "@outer/design-contract"],
      },
      rollupOptions: {
        input: {
          index: resolve(__dirname, "main.ts"),
        },
      },
    },
  },
  preload: {
    resolve: { alias: aliases, conditions: ["development"] },
    ssr: { resolve: { conditions: ["development"] } },
    build: {
      emptyOutDir: true,
      outDir: resolve(fixtureOutputRoot, "preload"),
      externalizeDeps: false,
      rollupOptions: {
        input: { index: resolve(__dirname, "../src/main/preload.ts") },
        output: { intro: "{", outro: "}" },
      },
    },
  },
  renderer: mergeConfig(
    outerClientViteConfig({
      dev: command === "serve",
      rootDir: repositoryRoot,
    }),
    {
      define: {
        "import.meta.env.OUTER_LOCAL_RUNTIME_IDS": JSON.stringify(
          command === "serve" ? await readOnboardingRuntimeIds() : [],
        ),
      },
      base: "./",
      build: {
        emptyOutDir: true,
        outDir: resolve(fixtureOutputRoot, "renderer"),
        rollupOptions: {
          input: {
            index: resolve(rendererRoot, "index.html"),
          },
        },
      },
      resolve: {
        alias: aliases,
        conditions: ["development"],
        dedupe: ["react", "react-dom"],
      },
      root: productRoot,
    },
  ),
}))
