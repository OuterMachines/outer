#!/usr/bin/env bun

import { execFileSync } from "@outer/process-environment/native"
import { makeHostProcessEnvironment } from "@outer/process-environment/host"
import { materializeProcessEnvironment } from "@outer/process-environment/process"
import { Effect } from "effect"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { runDesktopReleaseBuilder } from "#desktop-release-builder"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const desktopRoot = path.resolve(__dirname, "..")

function parseArgs(argv) {
  const args = {
    platform: "",
    arch: "",
    version: "",
    signed: false,
    skipBuild: false,
    outputDir: "",
    builtOnTailnetAddress: "",
  }

  for (let index = 2; index < argv.length; index += 1) {
    const arg = argv[index]
    switch (arg) {
      case "--":
        break
      case "--output-dir":
        args.outputDir = argv[index + 1] ?? ""
        index += 1
        break
      case "--platform":
        args.platform = argv[index + 1] ?? ""
        index += 1
        break
      case "--arch":
        args.arch = argv[index + 1] ?? ""
        index += 1
        break
      case "--version":
        args.version = argv[index + 1] ?? ""
        index += 1
        break
      case "--built-on-tailnet-address":
        args.builtOnTailnetAddress = argv[index + 1] ?? ""
        index += 1
        break
      case "--signed":
        args.signed = true
        break
      case "--skip-build":
        args.skipBuild = true
        break
      default:
        throw new Error(`Unknown argument: ${arg}`)
    }
  }

  return args
}

function resolveDesktopUpdateChannel(version) {
  if (/-local\.\d+$/u.test(version)) return "local"
  return version.includes("-") ? "beta" : "latest"
}

function resolvePlatformFlag(platform) {
  switch (platform) {
    case "mac":
      return "--mac"
    case "linux":
      return "--linux"
    case "win":
      return "--win"
    default:
      throw new Error(`Unsupported desktop build platform "${platform}".`)
  }
}

function resolveArchFlag(arch) {
  switch (arch) {
    case "arm64":
      return "--arm64"
    case "x64":
      return "--x64"
    case "universal":
      return "--universal"
    default:
      throw new Error(`Unsupported desktop build arch "${arch}".`)
  }
}

function main() {
  const args = parseArgs(process.argv)
  if (!args.platform || !args.arch || !args.version) {
    throw new Error(
      "Usage: bun products/desktop/scripts/build-artifact.mjs --platform <mac|linux|win> --arch <x64|arm64|universal> --version <semver> [--output-dir PATH] [--skip-build]",
    )
  }

  const updateChannel = resolveDesktopUpdateChannel(args.version)
  const environment = Effect.runSync(
    makeHostProcessEnvironment({
      purpose: "desktop_builder",
      managedPlatform: process.env,
      launchDeclaration: {
        OUTER_DESKTOP_SIGNED: args.signed ? "1" : "0",
        OUTER_DESKTOP_UPDATE_CHANNEL: updateChannel,
        OUTER_GATEWAY_EXECUTABLE_RELEASE_ROOT:
          process.env.OUTER_GATEWAY_EXECUTABLE_RELEASE_ROOT,
        OUTER_DESKTOP_RELEASE_ROOT: process.env.OUTER_DESKTOP_RELEASE_ROOT,
        OUTER_DESKTOP_LINUX_TARGETS: process.env.OUTER_DESKTOP_LINUX_TARGETS,
        OUTER_DESKTOP_STAGE_RESOURCES_ROOT:
          process.env.OUTER_DESKTOP_STAGE_RESOURCES_ROOT,
      },
    }),
  )

  if (!args.skipBuild)
    execFileSync("bun", ["run", "build"], {
      env: environment,
      cwd: desktopRoot,
      stdio: "inherit",
    })

  runDesktopReleaseBuilder({
    environment: Effect.runSync(materializeProcessEnvironment(environment)),
    argv: [
      "--publish",
      "never",
      resolvePlatformFlag(args.platform),
      resolveArchFlag(args.arch),
      `--config.extraMetadata.version=${args.version}`,
      ...(args.builtOnTailnetAddress
        ? [
            `--config.extraMetadata.outerBuiltOnTailnetAddress=${args.builtOnTailnetAddress}`,
          ]
        : []),
      ...(args.outputDir
        ? [
            `--config.directories.output=${path.resolve(desktopRoot, args.outputDir)}`,
          ]
        : []),
    ],
  })
}

main()
