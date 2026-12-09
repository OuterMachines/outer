import { execFileSync } from "@outer/process-environment/native"
import { makeHostProcessEnvironment } from "@outer/process-environment/host"
import { Effect } from "effect"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { Arch, type Configuration } from "electron-builder"
import {
  DESKTOP_BUNDLE_IDENTIFIER,
  DESKTOP_COPYRIGHT,
  DESKTOP_LINUX_EXECUTABLE_NAME,
  DESKTOP_LINUX_MAINTAINER,
  DESKTOP_PRODUCT_NAME,
} from "#desktop-branding"
import {
  createDisposableDesktopReleaseRoot,
  refreshDesktopReleaseRootManifest,
  verifyCommittedPngAsset,
} from "./scripts/desktop-release-root.mjs"
import {
  createReleaseSizeSnapshot,
  writeReleaseSizeReport,
} from "./scripts/release-size-policy.mjs"
import { resolveDesktopMacSigningPolicy } from "./src/shared/desktop-signing-policy"
import { buildLocationHelperApp } from "./scripts/location-helper-app.mjs"
import {
  BETA_RELEASE_TAG_PREFIX,
  PUBLIC_RELEASE_REPOSITORY,
  PUBLIC_RELEASE_TAG_PREFIX,
} from "./src/shared/update-config"

const packageRoot = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(packageRoot, "../..")

function desktopBuildEnvironment(
  additions: Readonly<Record<string, string | undefined>> = {},
) {
  return Effect.runSync(
    makeHostProcessEnvironment({
      purpose: "desktop_builder",
      managedPlatform: process.env,
      launchDeclaration: {
        OUTER_GATEWAY_EXECUTABLE_RELEASE_ROOT:
          process.env.OUTER_GATEWAY_EXECUTABLE_RELEASE_ROOT,
        npm_config_cache: process.env.npm_config_cache,
        npm_config_userconfig: process.env.npm_config_userconfig,
        ...additions,
      },
    }),
  )
}
const desktopAssetsPath = path.join(packageRoot, "assets")
const appIconPath = path.join(desktopAssetsPath, "app-icons", "icons", "icon")
const sourceAppIconIcnsPath = `${appIconPath}.icns`
const sourceAppIconIcoPath = `${appIconPath}.ico`
const linuxIconsPath = path.dirname(appIconPath)
const linuxMetainfoPath = path.join(
  packageRoot,
  "resources",
  "linux",
  `${DESKTOP_BUNDLE_IDENTIFIER}.metainfo.xml`,
)
const sourceDmgBackgroundPath = path.join(
  desktopAssetsPath,
  "dmg-background.png",
)
const sourceDmgBackground2xPath = path.join(
  desktopAssetsPath,
  "dmg-background@2x.png",
)
const dmgBackgroundAssets = [
  {
    sourcePath: sourceDmgBackgroundPath,
    fileName: "dmg-background.png",
    width: 658,
    height: 498,
    sha256: "c1774e7ba0eef393219cded2966ae9d0244b54b223acae0cdc29036e53eb0ea6",
  },
  {
    sourcePath: sourceDmgBackground2xPath,
    fileName: "dmg-background@2x.png",
    width: 1316,
    height: 996,
    sha256: "d8479df31e74e2dc332390524eade955996c0392e59ebc8f6ea0c9d79ddfb0ba",
  },
] as const
for (const asset of dmgBackgroundAssets) {
  verifyCommittedPngAsset(asset.sourcePath, asset)
}
const releaseSizeBudgetPath = path.join(
  packageRoot,
  "release-size-budgets.json",
)
const releaseRoot = createDisposableDesktopReleaseRoot({
  repoRoot,
  desktopRoot: packageRoot,
  releaseRoot: process.env.OUTER_DESKTOP_RELEASE_ROOT?.trim() || undefined,
  targetPlatform: process.platform,
  targetArch: process.arch,
  buildAssets: [
    [sourceAppIconIcnsPath, "icon.icns"],
    [sourceAppIconIcoPath, "icon.ico"],
    ...dmgBackgroundAssets.map(
      (asset) => [asset.sourcePath, asset.fileName] as const,
    ),
  ],
})
const releaseResourcesRoot = path.join(releaseRoot, "resources")
const gatewayResourcePath = path.join(releaseResourcesRoot, "gateway")
const appIconIcnsPath = path.join(releaseRoot, "build-assets", "icon.icns")
const appIconIcoPath = path.join(releaseRoot, "build-assets", "icon.ico")
const dmgBackgroundPath = path.join(
  releaseRoot,
  "build-assets",
  "dmg-background.png",
)
const dmgBackground2xPath = path.join(
  releaseRoot,
  "build-assets",
  "dmg-background@2x.png",
)
const dmgBackgroundTiffPath = path.join(
  releaseRoot,
  "build-assets",
  "dmg-background.tiff",
)
const dmgHiddenSupportFileLocation = { x: 329, y: 720 }
const nodeGypCliPath = path.join(
  repoRoot,
  "node_modules",
  "node-gyp",
  "bin",
  "node-gyp.js",
)
const stageGatewayScriptPath = path.join(
  packageRoot,
  "scripts",
  "stage-compiled-gateway.mjs",
)
const configuredUpdateChannel = process.env.OUTER_DESKTOP_UPDATE_CHANNEL?.trim()
const updateChannel =
  configuredUpdateChannel === "beta" || configuredUpdateChannel === "local"
    ? configuredUpdateChannel
    : "latest"
const isSignedBuild = process.env.OUTER_DESKTOP_SIGNED === "1"
const isLocalBuild = updateChannel === "local"
const LOCAL_BUILD_COMPRESSION_LEVEL = "5"
if (isLocalBuild)
  process.env.ELECTRON_BUILDER_COMPRESSION_LEVEL ??=
    LOCAL_BUILD_COMPRESSION_LEVEL
const macSignIgnore = [
  "/Contents/Resources/gateway/",
  ...(isLocalBuild ? ["\\.lproj/locale\\.pak$"] : []),
]
const publishReleaseType = updateChannel === "latest" ? "release" : "prerelease"
const publishTagPrefix =
  updateChannel === "beta" ? BETA_RELEASE_TAG_PREFIX : PUBLIC_RELEASE_TAG_PREFIX
const linuxTargets = process.env.OUTER_DESKTOP_LINUX_TARGETS?.split(",")
  .map((target) => target.trim())
  .filter(Boolean) ?? ["AppImage"]

const dmgNativeModules = [
  {
    modulePath: path.join(repoRoot, "node_modules", "macos-alias"),
    binaryPath: path.join(
      repoRoot,
      "node_modules",
      "macos-alias",
      "build",
      "Release",
      "volume.node",
    ),
  },
  {
    modulePath: path.join(repoRoot, "node_modules", "fs-xattr"),
    binaryPath: path.join(
      repoRoot,
      "node_modules",
      "fs-xattr",
      "build",
      "Release",
      "xattr.node",
    ),
  },
] as const

function resolveComputerPlatform(platform: string) {
  switch (platform) {
    case "mac":
      return "darwin"
    case "windows":
      return "win32"
    case "linux":
      return "linux"
    default:
      return platform
  }
}

function resolveArchName(arch: Arch) {
  switch (arch) {
    case Arch.arm64:
      return "arm64"
    case Arch.ia32:
      return "ia32"
    case Arch.universal:
      return "universal"
    case Arch.armv7l:
      return "armv7l"
    case Arch.x64:
    default:
      return "x64"
  }
}

function ensureDmgNativeModules(platform: string) {
  if (platform !== "darwin") {
    return
  }

  for (const module of dmgNativeModules) {
    if (!fs.existsSync(module.modulePath)) {
      continue
    }

    if (fs.existsSync(module.binaryPath)) {
      continue
    }

    execFileSync(process.execPath, [nodeGypCliPath, "rebuild"], {
      cwd: module.modulePath,
      env: desktopBuildEnvironment(),
      encoding: "utf8",
      stdio: "inherit",
    })
  }
}

function buildDmgBackgroundTiff(platform: string) {
  if (platform !== "darwin") {
    return
  }

  execFileSync(
    "tiffutil",
    [
      "-cathidpicheck",
      dmgBackgroundPath,
      dmgBackground2xPath,
      "-out",
      dmgBackgroundTiffPath,
    ],
    {
      env: desktopBuildEnvironment(),
      encoding: "utf8",
      stdio: "inherit",
    },
  )
}

function stageDistributionAssets(platform: string, arch: string) {
  execFileSync(
    process.execPath,
    [stageGatewayScriptPath, "--platform", platform, "--arch", arch],
    {
      env: desktopBuildEnvironment({
        OUTER_DESKTOP_STAGE_RESOURCES_ROOT: releaseResourcesRoot,
      }),
      encoding: "utf8",
      stdio: "inherit",
    },
  )
}

function resolvePackagedAppPath(appOutDir: string, platform: string) {
  return platform === "darwin"
    ? path.join(appOutDir, `${DESKTOP_PRODUCT_NAME}.app`)
    : appOutDir
}

let packagedReleaseContext:
  | {
      appOutDir: string
      platform: string
      arch: string
    }
  | undefined

function validatePackagedReleaseSize(
  appOutDir: string,
  platform: string,
  arch: string,
  artifactPaths: string[] = [],
) {
  const appPath = resolvePackagedAppPath(appOutDir, platform)
  const snapshot = createReleaseSizeSnapshot({
    budgetPath: releaseSizeBudgetPath,
    platform,
    arch,
    gatewayRoot: gatewayResourcePath,
    appPath,
    artifactPaths,
  })
  const reportPath = path.join(
    appOutDir,
    `${DESKTOP_PRODUCT_NAME}.release-size-report.json`,
  )
  writeReleaseSizeReport(reportPath, {
    schemaVersion: 1,
    producer: "products/desktop/electron-builder.config.ts",
    releaseRoot,
    reportPath,
    ...snapshot,
  })
  packagedReleaseContext = { appOutDir, platform, arch }
  return snapshot
}

function resolvePackagedResourcesPath(
  appOutDir: string,
  platform: string,
  productName: string,
) {
  if (platform === "darwin") {
    return path.join(appOutDir, `${productName}.app`, "Contents", "Resources")
  }

  return path.join(appOutDir, "resources")
}

function ensurePackagedResource(
  resourcesPath: string,
  sourcePath: string,
  targetName: string,
) {
  const targetPath = path.join(resourcesPath, targetName)
  if (!fs.existsSync(sourcePath)) {
    return
  }

  fs.rmSync(targetPath, { force: true, recursive: true })
  fs.mkdirSync(resourcesPath, { recursive: true })
  fs.cpSync(sourcePath, targetPath, { recursive: true })
}

function resolveWindowsConfig(): NonNullable<Configuration["win"]> {
  const winConfig: NonNullable<Configuration["win"]> = {
    icon: appIconIcoPath,
    target: ["nsis"],
  }

  if (!isSignedBuild) {
    winConfig.signAndEditExecutable = false
    return winConfig
  }

  winConfig.azureSignOptions = {
    publisherName:
      process.env.AZURE_TRUSTED_SIGNING_PUBLISHER_NAME?.trim() ?? "",
    endpoint: process.env.AZURE_TRUSTED_SIGNING_ENDPOINT?.trim() ?? "",
    certificateProfileName:
      process.env.AZURE_TRUSTED_SIGNING_CERTIFICATE_PROFILE_NAME?.trim() ?? "",
    codeSigningAccountName:
      process.env.AZURE_TRUSTED_SIGNING_ACCOUNT_NAME?.trim() ?? "",
    fileDigest:
      process.env.AZURE_TRUSTED_SIGNING_FILE_DIGEST?.trim() || "SHA256",
    timestampDigest:
      process.env.AZURE_TRUSTED_SIGNING_TIMESTAMP_DIGEST?.trim() || "SHA256",
    timestampRfc3161:
      process.env.AZURE_TRUSTED_SIGNING_TIMESTAMP_RFC3161?.trim() ||
      "http://timestamp.acs.microsoft.com",
  }

  return winConfig
}

const macConfig: NonNullable<Configuration["mac"]> = {
  category: "public.app-category.developer-tools",
  target: ["dmg", "zip"],
  icon: appIconIcnsPath,
  gatekeeperAssess: false,
  entitlements: "resources/entitlements.mac.plist",
  entitlementsInherit: "resources/entitlements.mac.plist",
  signIgnore: macSignIgnore,
  ...(isLocalBuild ? { timestamp: "none" } : {}),
  extendInfo: {
    NSLocationUsageDescription:
      "Allow Outer to attach your current location to a message you choose to send.",
    NSLocationWhenInUseUsageDescription:
      "Allow Outer to attach your current location to a message you choose to send.",
    NSMicrophoneUsageDescription:
      "Allow Outer to use your microphone for dictation.",
  },
  ...resolveDesktopMacSigningPolicy(process.env),
}

const config: Configuration = {
  appId: DESKTOP_BUNDLE_IDENTIFIER,
  productName: DESKTOP_PRODUCT_NAME,
  copyright: DESKTOP_COPYRIGHT,
  electronUpdaterCompatibility: ">=2.16",
  electronVersion: "45.6.2",
  toolsets: { appimage: "1.0.3" },
  asar: true,
  npmRebuild: false,
  nodeGypRebuild: false,
  protocols: [
    {
      name: DESKTOP_PRODUCT_NAME,
      schemes: ["outer"],
    },
  ],
  directories: {
    app: releaseRoot,
    output: path.join(packageRoot, "dist"),
    buildResources: path.join(releaseRoot, "build-assets"),
  },
  files: [
    "LICENSE",
    "NOTICE",
    "THIRD-PARTY-NOTICES.txt",
    "out/main/**/*",
    "out/preload/**/*",
    "package.json",
    "node_modules/**/*",
  ],
  extraResources: [
    { from: gatewayResourcePath, to: "gateway", filter: ["**/*"] },
    { from: path.join(releaseRoot, "LICENSE"), to: "LICENSE.outer.txt" },
    { from: path.join(releaseRoot, "NOTICE"), to: "NOTICE.outer.txt" },
    {
      from: path.join(releaseRoot, "THIRD-PARTY-NOTICES.txt"),
      to: "THIRD-PARTY-NOTICES.txt",
    },
  ],
  electronFuses: {
    runAsNode: false,
    enableCookieEncryption: true,
    enableNodeOptionsEnvironmentVariable: false,
    enableNodeCliInspectArguments: false,
    enableEmbeddedAsarIntegrityValidation: true,
    onlyLoadAppFromAsar: true,
  },
  mac: macConfig,
  dmg: {
    background: dmgBackgroundTiffPath,
    icon: appIconIcnsPath,
    iconSize: 128,
    format: "UDZO",
    contents: [
      { x: 194, y: 282, type: "file" },
      { x: 464, y: 282, type: "link", path: "/Applications" },
      {
        ...dmgHiddenSupportFileLocation,
        type: "file",
        path: dmgBackgroundTiffPath,
        name: ".background.tiff",
      },
      {
        ...dmgHiddenSupportFileLocation,
        type: "file",
        path: appIconIcnsPath,
        name: ".VolumeIcon.icns",
      },
    ],
  },
  win: resolveWindowsConfig(),
  linux: {
    category: "Development",
    target: linuxTargets,
    executableName: DESKTOP_LINUX_EXECUTABLE_NAME,
    icon: linuxIconsPath,
    synopsis: "Desktop app for Outer",
    maintainer: DESKTOP_LINUX_MAINTAINER,
    extraResources: [
      {
        from: linuxIconsPath,
        to: "icons",
        filter: ["256x256.png", "512x512.png"],
      },
    ],
  },
  deb: {
    packageName: DESKTOP_LINUX_EXECUTABLE_NAME,
    artifactName: `${DESKTOP_LINUX_EXECUTABLE_NAME}_\${version}_\${arch}.\${ext}`,
    depends: [
      "libasound2t64 | libasound2",
      "libatspi2.0-0t64 | libatspi2.0-0",
      "libgbm1",
      "libgtk-3-0t64 | libgtk-3-0",
      "libnotify4",
      "libnss3",
      "libsecret-1-0",
      "libuuid1",
      "libxss1",
      "libxtst6",
      "xdg-utils",
    ],
    fpm: [
      `${linuxMetainfoPath}=/usr/share/metainfo/${DESKTOP_BUNDLE_IDENTIFIER}.metainfo.xml`,
      `${path.join(repoRoot, "LICENSE")}=/usr/share/doc/${DESKTOP_LINUX_EXECUTABLE_NAME}/copyright`,
    ],
  },
  publish: [
    {
      provider: "github",
      owner: PUBLIC_RELEASE_REPOSITORY.owner,
      repo: PUBLIC_RELEASE_REPOSITORY.name,
      releaseType: publishReleaseType,
      tagNamePrefix: publishTagPrefix,
      vPrefixedTagName: false,
      ...(updateChannel === "latest" ? {} : { channel: updateChannel }),
    },
  ],
  beforePack: async (context) => {
    const platform = resolveComputerPlatform(context.electronPlatformName)
    const arch = resolveArchName(context.arch)
    ensureDmgNativeModules(platform)
    buildDmgBackgroundTiff(platform)
    stageDistributionAssets(platform, arch)
    refreshDesktopReleaseRootManifest({
      releaseRoot,
      targetPlatform: platform,
      targetArch: arch,
    })
  },
  afterPack: async (context) => {
    const resourcesPath = resolvePackagedResourcesPath(
      context.appOutDir,
      context.electronPlatformName,
      DESKTOP_PRODUCT_NAME,
    )

    ensurePackagedResource(resourcesPath, gatewayResourcePath, "gateway")
    if (context.electronPlatformName === "darwin") {
      buildLocationHelperApp(
        resolvePackagedAppPath(context.appOutDir, "darwin"),
        resolveArchName(context.arch),
      )
    }
    validatePackagedReleaseSize(
      context.appOutDir,
      resolveComputerPlatform(context.electronPlatformName),
      resolveArchName(context.arch),
    )
  },
  artifactBuildCompleted: async (artifact) => {
    if (!packagedReleaseContext) return
    validatePackagedReleaseSize(
      packagedReleaseContext.appOutDir,
      packagedReleaseContext.platform,
      packagedReleaseContext.arch,
      [artifact.file],
    )
  },
  afterAllArtifactBuild: async (result) => {
    if (packagedReleaseContext) {
      validatePackagedReleaseSize(
        packagedReleaseContext.appOutDir,
        packagedReleaseContext.platform,
        packagedReleaseContext.arch,
        result.artifactPaths,
      )
    }
    return []
  },
}

export default config
