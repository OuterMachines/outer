#!/usr/bin/env bun

import { execFileSync } from "@outer/process-environment/native"
import { makeHostProcessEnvironment } from "@outer/process-environment/host"
import { Effect } from "effect"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import {
  inventoryPreparedProductPluginAuthority,
  stagePreparedProductPluginAuthority,
} from "./lib/product-plugin-artifact-plan.mjs"

const scriptDir = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(scriptDir, "..")
const [distributionArgument, productRootArgument, ...options] =
  process.argv.slice(2)
function parseAuthorityOptions(argv) {
  if (argv.length === 0) return null
  if (argv.length !== 4) return null
  const values = new Map()
  for (let index = 0; index < argv.length; index += 2) {
    const name = argv[index]
    const value = argv[index + 1]
    if (
      !["--output-report", "--authority-root"].includes(name) ||
      values.has(name) ||
      !value?.trim() ||
      value.startsWith("-") ||
      value.includes("=")
    ) {
      return null
    }
    values.set(name, value)
  }
  return values.size === 2 ? values : null
}

const authorityOptions = parseAuthorityOptions(options)
const outputReportArgument = authorityOptions?.get("--output-report")
const authorityRootArgument = authorityOptions?.get("--authority-root")

if (
  !distributionArgument ||
  !productRootArgument ||
  (options.length > 0 && !authorityOptions)
) {
  throw new Error(
    "Usage: prepare-product-plugin-artifacts.mjs <distribution.json> <product-root> [--output-report <absent-file> --authority-root <absent-directory>]",
  )
}

const sourceDistributionPath = path.resolve(repoRoot, distributionArgument)
let distributionPath = sourceDistributionPath
const productRoot = fs.realpathSync(path.resolve(repoRoot, productRootArgument))
const preparePluginScript = path.join(
  repoRoot,
  "packages/authoring/scripts/prepare-product-plugins.ts",
)
const distroRoot = path.join(repoRoot, "packages/distro")
function decodeCanonicalProductDistribution() {
  try {
    const decoded = execFileSync(
      "bun",
      [
        "--conditions=development",
        "-e",
        [
          'import { decodeProductDistributionDocument } from "@outer/distro/product-distribution"',
          'import { Effect } from "effect"',
          "const source = await new Response(Bun.stdin.stream()).text()",
          "const document = await Effect.runPromise(decodeProductDistributionDocument(JSON.parse(source)))",
          "process.stdout.write(JSON.stringify(document))",
        ].join(";"),
      ],
      {
        env: Effect.runSync(
          makeHostProcessEnvironment({
            purpose: "artifact_builder",
            managedPlatform: process.env,
          }),
        ),
        cwd: distroRoot,
        input: fs.readFileSync(distributionPath, "utf8"),
        encoding: "utf8",
        stdio: ["pipe", "pipe", "pipe"],
      },
    )
    return JSON.parse(decoded)
  } catch (cause) {
    const detail = cause?.stderr?.toString().trim()
    throw new Error(
      `Invalid product distribution document ${distributionPath}${detail ? `: ${detail}` : ""}`,
      { cause },
    )
  }
}

let document = decodeCanonicalProductDistribution()

let marketplaceCatalogPath = null
if (document.marketplaceCatalog !== null) {
  marketplaceCatalogPath = path.resolve(
    productRoot,
    document.marketplaceCatalog,
  )
  const relativeMarketplaceCatalogPath = path.relative(
    productRoot,
    marketplaceCatalogPath,
  )
  if (
    !relativeMarketplaceCatalogPath ||
    relativeMarketplaceCatalogPath.startsWith("..") ||
    path.isAbsolute(relativeMarketplaceCatalogPath) ||
    path.basename(marketplaceCatalogPath) !== "marketplace.json" ||
    !fs.existsSync(marketplaceCatalogPath) ||
    !fs.statSync(marketplaceCatalogPath).isFile()
  ) {
    throw new Error(
      `Product marketplace catalog is unavailable inside the configured root: ${document.marketplaceCatalog}`,
    )
  }
  if (fs.realpathSync(marketplaceCatalogPath) !== marketplaceCatalogPath) {
    throw new Error(
      `Product marketplace catalog must not traverse a symbolic link: ${document.marketplaceCatalog}`,
    )
  }
}

if (document.marketplaceCatalog !== null) {
  execFileSync(
    "bun",
    ["--conditions=development", preparePluginScript, sourceDistributionPath],
    {
      env: Effect.runSync(
        makeHostProcessEnvironment({
          purpose: "artifact_builder",
          managedPlatform: process.env,
        }),
      ),
      cwd: repoRoot,
      stdio: "inherit",
    },
  )
  distributionPath = path.join(
    repoRoot,
    ".cache/outer/prepared-products",
    path.relative(repoRoot, sourceDistributionPath),
  )
  document = decodeCanonicalProductDistribution()
}

if (outputReportArgument) {
  const outputReport = path.resolve(process.cwd(), outputReportArgument)
  const authorityRoot = path.resolve(process.cwd(), authorityRootArgument)
  if (fs.existsSync(outputReport)) {
    throw new Error(`Preparation report already exists: ${outputReport}`)
  }
  fs.mkdirSync(path.dirname(outputReport), { recursive: true })
  stagePreparedProductPluginAuthority({
    document,
    productRoot,
    authorityRoot,
  })
  const report = inventoryPreparedProductPluginAuthority({
    document,
    distributionPath,
    productRoot,
    authorityRoot,
  })
  fs.writeFileSync(outputReport, `${JSON.stringify(report, null, 2)}\n`, {
    flag: "wx",
    mode: 0o644,
  })
}
