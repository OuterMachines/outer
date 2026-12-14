import { resolve } from "node:path"
import { defineConfig } from "electron-vite"

export default defineConfig(() => {
  return {
    main: {
      clearScreen: false,
      resolve: {
        alias: {
          "@outer/sdk/gate/server": resolve(
            __dirname,
            "../../packages/sdk/src/gate/server.ts",
          ),
          "@": resolve(__dirname, "./src"),
          "@main": resolve(__dirname, "./src/main"),
        },
      },
      build: {
        externalizeDeps: {
          exclude: ["@outer/client", "@outer/design-contract", "@outer/sdk"],
        },
        rollupOptions: {
          input: {
            index: resolve(__dirname, "src/main/bootstrap.ts"),
          },
        },
      },
    },
    preload: {
      clearScreen: false,
      resolve: {
        alias: {
          "@": resolve(__dirname, "./src"),
          "@main": resolve(__dirname, "./src/main"),
        },
      },
      build: {
        externalizeDeps: false,
        rollupOptions: {
          input: {
            web: resolve(__dirname, "src/main/web-preload.ts"),
            "browser-preview-guest": resolve(
              __dirname,
              "src/main/browser-preview-guest-preload.ts",
            ),
          },
          output: { intro: "{", outro: "}" },
        },
      },
    },
  }
})
