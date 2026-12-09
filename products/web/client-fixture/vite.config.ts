import { readOnboardingRuntimeIds } from "@outer/product-outer/onboarding-runtime-discovery"
import { resolve } from "node:path"
import { outerClientViteConfig } from "@outer/ui-react/vite"
import { defineConfig, mergeConfig } from "vite"

const fixtureRoot = resolve(__dirname)
const repositoryRoot = resolve(__dirname, "../../..")

export default defineConfig(async ({ command }) =>
  mergeConfig(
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
      base: command === "build" ? "./" : "/",
      build: {
        emptyOutDir: true,
        outDir: resolve(__dirname, "../dist/client-fixture"),
        rollupOptions: {
          input: resolve(__dirname, "index.html"),
        },
      },
      resolve: {
        alias: {
          "@": resolve(__dirname, "../src"),
        },
        conditions: ["development"],
        dedupe: ["react", "react-dom"],
      },
      root: fixtureRoot,
    },
  ),
)
