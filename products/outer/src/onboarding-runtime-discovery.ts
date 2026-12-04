import { Effect } from "effect"
import { isInstalledCommand } from "@outer/process-environment/process"
import * as BunServices from "@outer/utils/bun-services"

const runtimeCommands = ["claude", "codex", "opencode", "pi"] as const

export const discoverOnboardingRuntimes = (place: {
  readonly path: string
  readonly home: string
}) =>
  Effect.filter(runtimeCommands, (name) =>
    isInstalledCommand({
      name,
      searchPath: place.path,
      homeDirectory: place.home,
    }),
  )

export const readOnboardingRuntimeIds = () =>
  Effect.runPromise(
    discoverOnboardingRuntimes({
      path: process.env.PATH ?? "",
      home: process.env.HOME ?? process.env.USERPROFILE ?? "",
    }).pipe(Effect.provide(BunServices.layer)),
  )
