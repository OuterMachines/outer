import { spawnSync } from "@outer/process-environment/native"
import { makeHostProcessEnvironment } from "@outer/process-environment/host"
import { Effect } from "effect"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { pathToFileURL } from "node:url"

export function desktopReleaseBuilderPlan(input = {}) {
  const desktopRoot =
    input.desktopRoot ?? path.resolve(import.meta.dirname, "..")
  const releaseRoot =
    input.releaseRoot ??
    fs.mkdtempSync(path.join(os.tmpdir(), "outer-desktop-release-"))
  const configPath = path.join(desktopRoot, "electron-builder.config.ts")
  const cliPath = path.join(
    desktopRoot,
    "node_modules",
    "electron-builder",
    "cli.js",
  )
  fs.mkdirSync(releaseRoot, { recursive: true })
  return {
    cliPath,
    releaseRoot,
    argv: [
      cliPath,
      "--projectDir",
      releaseRoot,
      "--config",
      configPath,
      ...(input.argv ?? []),
    ],
  }
}

export function runDesktopReleaseBuilder(input = {}) {
  const environment = input.environment ?? process.env
  const givenReleaseRoot =
    input.releaseRoot ??
    environment.OUTER_DESKTOP_RELEASE_ROOT?.trim() ??
    undefined
  const plan = desktopReleaseBuilderPlan({
    argv: input.argv,
    desktopRoot: input.desktopRoot,
    releaseRoot: givenReleaseRoot,
  })
  const result = spawnSync(process.execPath, plan.argv, {
    env: Effect.runSync(
      makeHostProcessEnvironment({
        purpose: "desktop_builder",
        managedPlatform: environment,
        launchDeclaration: {
          OUTER_DESKTOP_RELEASE_ROOT: plan.releaseRoot,
          OUTER_GATEWAY_EXECUTABLE_RELEASE_ROOT:
            environment.OUTER_GATEWAY_EXECUTABLE_RELEASE_ROOT,
          OUTER_DESKTOP_UPDATE_CHANNEL:
            environment.OUTER_DESKTOP_UPDATE_CHANNEL,
          OUTER_DESKTOP_SIGNED: environment.OUTER_DESKTOP_SIGNED,
          OUTER_DESKTOP_LINUX_TARGETS: environment.OUTER_DESKTOP_LINUX_TARGETS,
          OUTER_DESKTOP_STAGE_RESOURCES_ROOT:
            environment.OUTER_DESKTOP_STAGE_RESOURCES_ROOT,
          APPLE_SIGN_IDENTITY: environment.APPLE_SIGN_IDENTITY,
          APPLE_ID: environment.APPLE_ID,
          APPLE_APP_SPECIFIC_PASSWORD: environment.APPLE_APP_SPECIFIC_PASSWORD,
          APPLE_TEAM_ID: environment.APPLE_TEAM_ID,
          APPLE_KEYCHAIN_PROFILE: environment.APPLE_KEYCHAIN_PROFILE,
          APPLE_KEYCHAIN: environment.APPLE_KEYCHAIN,
          CSC_LINK: environment.CSC_LINK,
          CSC_KEY_PASSWORD: environment.CSC_KEY_PASSWORD,
          CSC_NAME: environment.CSC_NAME,
          CSC_IDENTITY_AUTO_DISCOVERY: environment.CSC_IDENTITY_AUTO_DISCOVERY,
          GH_TOKEN: environment.GH_TOKEN,
          npm_config_cache: environment.npm_config_cache,
          npm_config_userconfig: environment.npm_config_userconfig,
        },
      }),
    ),
    stdio: "inherit",
  })
  if (result.error) throw result.error
  if (result.status !== 0) {
    throw new Error(
      `Electron Builder failed from disposable project root ${plan.releaseRoot} with exit code ${result.status ?? "unknown"}.`,
    )
  }
  if (!givenReleaseRoot)
    fs.rmSync(plan.releaseRoot, { recursive: true, force: true })
  return plan
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  runDesktopReleaseBuilder({ argv: process.argv.slice(2) })
}
