import { defineConfig } from "drizzle-kit"

export default defineConfig({
  dialect: "sqlite",
  dbCredentials: {
    url:
      process.env.OUTER_DRIZZLE_STUDIO_DB ??
      `${process.env.HOME}/Library/Application Support/Outer/runtime/gateway.sqlite`,
  },
})
