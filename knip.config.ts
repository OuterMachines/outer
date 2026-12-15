import type { KnipConfig } from "knip"

const cssImports = (text: string) =>
  [...text.matchAll(/@import\s+["']([^"']+)["']/gu)]
    .map(([, specifier]) => `import "${specifier}"`)
    .join("\n")

const presentationsAndHooksKeptByTheOwner = [
  "packages/client/src/internal/presentation-cell-host/presentation-cell-host.ts",
  "packages/services/src/presentation-cell/protocol.ts",
  "packages/services/src/ui-document/protocol.ts",
  "packages/invocation-runtime/src/services/hooks/decoders.ts",
  "packages/invocation-runtime/src/services/types/hook-schemas.ts",
]

const readAsSourceTextByScripts = [
  "capabilities/plugins/opencode/src/opencode-places.ts",
  "capabilities/plugins/opencode/src/opencode-plugin.ts",
  "capabilities/plugins/place-firecracker/src/release-server-bundle.ts",
  "packages/visor/src/firecracker/guest-image.ts",
  "packages/visor/src/firecracker/protocol.ts",
]

const typeCheckerAssertions = [
  "packages/distro/src/gateway/http/gateway-route-table.ts",
]

const writtenByGenerateSdk = [
  "packages/sdk/src/gate/gen/client/types.gen.ts",
  "packages/sdk/src/gate/gen/client/utils.gen.ts",
  "packages/sdk/src/gate/gen/core/bodySerializer.gen.ts",
  "packages/sdk/src/gate/gen/core/pathSerializer.gen.ts",
  "packages/sdk/src/gate/gen/core/types.gen.ts",
  "packages/sdk/src/gate/gen/core/utils.gen.ts",
]

const reachedThroughAnInjectedAlias = [
  "products/desktop/src/main/services/desktop-settings.ts",
  "products/desktop/src/main/services/log.ts",
  "products/desktop/src/main/services/update.ts",
]

const runOwnBuildOutput = [
  "packages/distro/package.json",
  "packages/invocation-runtime/package.json",
]

const filesWithAliasedExports = [
  "capabilities/plugins/fleet-computer-exe/src/ids.ts",
  "capabilities/plugins/openai/src/voice-wire.ts",
  "capabilities/plugins/search-ranking/src/index.ts",
  "packages/client/src/internal/appearance-settings-contract/appearance-settings-contract.ts",
  "packages/distro/src/fleet/computer-availability.ts",
  "packages/distro/src/plugins/plugin-sources.ts",
  "packages/distro/src/plugins/runtime-source-schema.ts",
  "packages/distro/src/task/ingress/interaction-delivery.ts",
  "packages/distro/src/task/replay/service.ts",
  "packages/distro/src/task/resources/meter.ts",
  "packages/gate/src/contracts/collective-activity.ts",
  "packages/gate/src/contracts/commands.ts",
  "packages/gate/src/contracts/computer-addresses.ts",
  "packages/gate/src/contracts/computer-pairing.ts",
  "packages/gate/src/contracts/folder-upload.ts",
  "packages/gate/src/contracts/model.ts",
  "packages/gate/src/contracts/runtime-rpc.ts",
  "packages/gate/src/contracts/space-subtree-command.ts",
  "packages/gate/src/contracts/task.ts",
  "packages/gate/src/contracts/workspace.ts",
  "packages/invocation-runtime/src/services/types/hook-schemas.ts",
  "packages/services/src/execution-surface/runtime.ts",
  "packages/services/src/model-graph/types.ts",
  "packages/services/src/sandbox/runner-rpc.ts",
  "packages/services/src/tool/protocol.ts",
  "packages/services/src/ui-document/protocol.ts",
  "packages/transcript/src/schema/event.ts",
  "products/desktop/src/shared/ipc/client-root-observer-ipc.ts",
]

const readAsSavedWorkflows = [
  "capabilities/plugins/coordinator/.outer/workflows/chat.js",
  "capabilities/plugins/discord/.outer/workflows/discord.js",
  "capabilities/plugins/imessage/.outer/workflows/imessage.js",
  "capabilities/plugins/linq/.outer/workflows/linq.js",
  "capabilities/plugins/linq/.outer/workflows/receiver.js",
  "capabilities/plugins/slack/.outer/workflows/receiver.js",
  "capabilities/plugins/slack/.outer/workflows/slack.js",
  "capabilities/plugins/telegram/.outer/workflows/receiver.js",
  "capabilities/plugins/telegram/.outer/workflows/telegram.js",
]

type IssueType =
  | "binaries"
  | "duplicates"
  | "exports"
  | "namespaceMembers"
  | "types"

const exceptionGroups: ReadonlyArray<
  readonly [ReadonlyArray<string>, ReadonlyArray<IssueType>]
> = [
  [presentationsAndHooksKeptByTheOwner, ["exports", "types"]],
  [readAsSourceTextByScripts, ["exports"]],
  [typeCheckerAssertions, ["exports"]],
  [writtenByGenerateSdk, ["exports", "types"]],
  [reachedThroughAnInjectedAlias, ["namespaceMembers"]],
  [filesWithAliasedExports, ["duplicates"]],
  [runOwnBuildOutput, ["binaries"]],
]

const ignoreIssues: Record<string, Array<IssueType>> = {}
for (const [files, issueTypes] of exceptionGroups)
  for (const file of files)
    ignoreIssues[file] = [...(ignoreIssues[file] ?? []), ...issueTypes]

const config: KnipConfig = {
  compilers: { css: cssImports },
  ignoreExportsUsedInFile: { class: true, interface: true },
  ignoreIssues,
  ignoreFiles: readAsSavedWorkflows,
  ignoreBinaries: ["codesign"],
  workspaces: {
    ".": {
      entry: [
        ".github/workflows/*.yml",
        "infra/gateway/scripts/tailnet-reachability-probe.mjs",
        "scripts/assemble-outer-release.mjs",
        "scripts/build-hosted-gateway-targets.mjs",
        "scripts/merge-desktop-update-manifests.mjs",
        "scripts/native-gateway-cli.mjs",
        "scripts/publish-outer-release.mjs",
        "scripts/resolve-release.mjs",
        "scripts/write-hosted-release-note.ts",
      ],
      ignoreDependencies: ["@effect/language-service"],
    },
    "capabilities/plugins/browse": {
      entry: ["src/place-server.ts"],
    },
    "capabilities/plugins/browser": {
      entry: ["src/mcp-server.ts", "src/linux-mcp-server.ts"],
    },
    "capabilities/plugins/terminals": {
      entry: ["src/place-server.ts"],
    },
    "capabilities/plugins/codex": {
      ignoreDependencies: ["@openai/codex"],
    },
    "capabilities/plugins/code-mode": {
      entry: ["src/runtime.ts"],
    },
    "capabilities/plugins/computer-use": {
      entry: ["src/mcp-server.ts", "src/linux-mcp-server.ts"],
    },
    "capabilities/plugins/discord": {
      entry: ["src/index.ts", "src/server.ts"],
    },
    "capabilities/plugins/documents": {
      entry: ["src/mcp-server.ts"],
    },
    "capabilities/plugins/goals": {
      entry: ["src/mcp-server.ts"],
    },
    "capabilities/plugins/images": {
      entry: ["src/mcp-server.ts"],
    },
    "capabilities/plugins/imessage": {
      entry: ["src/index.ts", "src/server.ts"],
    },
    "capabilities/plugins/linq": {
      entry: ["src/index.ts", "src/server.ts"],
    },
    "capabilities/plugins/memory": {
      entry: ["src/mcp-server.ts"],
    },
    "capabilities/plugins/opencode": {
      ignoreDependencies: [
        "@anthropic-ai/claude-agent-sdk",
        "@cursor/sdk",
        "@opencode/cli",
      ],
    },
    "capabilities/plugins/passwords": {
      entry: ["src/mcp-server.ts"],
    },
    "capabilities/plugins/place-apple-virtualization": {
      entry: [
        "scripts/fetch-linux-build-inputs.ts",
        "scripts/runtime-pack-installer.ts",
      ],
    },
    "capabilities/plugins/place-firecracker": {
      entry: ["scripts/privileged-broker-worker.ts"],
    },
    "capabilities/plugins/rex": {
      entry: ["src/place-server.ts"],
    },
    "capabilities/plugins/simulator": {
      entry: ["src/place-server.ts"],
      ignoreDependencies: ["agent-device"],
    },
    "capabilities/plugins/slack": {
      entry: ["src/index.ts", "src/server.ts"],
    },
    "capabilities/plugins/swarm": {
      entry: ["src/mcp-server.ts"],
    },
    "capabilities/plugins/telegram": {
      entry: ["src/index.ts", "src/server.ts"],
    },
    "capabilities/plugins/transcription": {
      entry: ["src/mcp-server.ts"],
    },
    "capabilities/plugins/vm-desktop": {
      entry: ["src/vm-mcp-server.ts"],
    },
    "packages/authoring": {
      entry: [
        "scripts/develop-product.ts",
        "scripts/prepare-product-plugins.ts",
      ],
    },
    "packages/distro": {
      entry: [
        "drizzle.studio.config.ts",
        "src/database/current-schema/drizzle-kit-schema.ts",
        "src/runtime-executable/embedded-web-assets.ts",
        "src/runtime-executable/platform.ts",
      ],
    },
    "packages/flauxde": {
      entry: ["src/launcher.ts"],
    },
    "packages/holo": {
      entry: ["src/launcher.ts"],
    },
    "packages/sdk": {
      ignore: [
        "src/gate/gen/client.gen.ts",
        "src/gate/gen/client/index.ts",
        "src/gate/gen/core/params.gen.ts",
        "src/gate/gen/core/queryKeySerializer.gen.ts",
        "src/gate/gen/types.gen.ts",
      ],
    },
    "packages/storybook": {
      entry: [".storybook-design-system/preview.tsx"],
      storybook: {
        config: [".storybook-design-system/main.ts"],
      },
    },
    "packages/tools": {
      ignoreDependencies: ["tree-sitter-bash"],
    },
    "packages/ui-react": {
      entry: ["src/astryx-theme.ts"],
      ignoreDependencies: ["@astryxdesign/cli"],
    },
    "packages/visor": {
      entry: ["scenarios/lease-holder.ts"],
    },
    "products/desktop": {
      entry: [
        "client-fixture/electron.vite.config.ts",
        "client-fixture/renderer/entry.tsx",
        "electron-builder.config.ts",
        "electron.vite.config.ts",
        "src/main/bootstrap.ts",
        "src/main/browser-preview-guest-preload.ts",
        "src/main/preload.ts",
        "src/main/web-preload.ts",
      ],
      ignoreUnresolved: ["#desktop-app-icon?asset"],
    },
    "products/docs": {
      entry: [
        "src/styles/custom.css",
        "vendor/toolbeam-docs-theme/styles/headings.css",
        "vendor/toolbeam-docs-theme/styles/markdown.css",
        "vendor/toolbeam-docs-theme/styles/theme.css",
        "vendor/toolbeam-docs-theme/styles/tsdoc.css",
      ],
      ignoreDependencies: ["@astrojs/check", "satteri", "toolbeam-docs-theme"],
    },
    "products/mobile": {
      entry: [
        "plugins/with-bot-widget.cjs",
        "plugins/with-mobile-production-boundary.cjs",
      ],
      ignoreDependencies: ["babel-preset-expo"],
    },
    "products/outer": {
      entry: [
        "scripts/build-hosted-gateway.mjs",
        "scripts/host-runtime-release.mjs",
        "src/development-entrypoint.ts",
        "src/execution-host-boundaries.ts",
      ],
      ignoreDependencies: [
        "@outer/plugin-anthropic",
        "@outer/plugin-auto-approve",
        "@outer/plugin-browser",
        "@outer/plugin-code-mode",
        "@outer/plugin-terminals",
        "@outer/plugin-coordinator",
        "@outer/plugin-cron",
        "@outer/plugin-discord",
        "@outer/plugin-docker",
        "@outer/plugin-documents",
        "@outer/plugin-fleet-computer-exe",
        "@outer/plugin-git",
        "@outer/plugin-github",
        "@outer/plugin-goals",
        "@outer/plugin-helpers",
        "@outer/plugin-images",
        "@outer/plugin-imessage",
        "@outer/plugin-just-bash",
        "@outer/plugin-jujutsu",
        "@outer/plugin-linq",
        "@outer/plugin-memory",
        "@outer/plugin-model-prices",
        "@outer/plugin-network",
        "@outer/plugin-openai",
        "@outer/plugin-opencode-zen",
        "@outer/plugin-outer-api",
        "@outer/plugin-outer-docs",
        "@outer/plugin-place-apple-macos",
        "@outer/plugin-place-apple-virtualization",
        "@outer/plugin-place-firecracker",
        "@outer/plugin-place-smolvm",
        "@outer/plugin-place-smolvm-cloud",
        "@outer/plugin-reminder",
        "@outer/plugin-search-ranking",
        "@outer/plugin-slack",
        "@outer/plugin-swarm",
        "@outer/plugin-tailscale",
        "@outer/plugin-tailscale-for-agents",
        "@outer/plugin-telegram",
        "@outer/plugin-transcription",
        "@outer/plugin-watchdog",
        "@outer/plugin-workflows",
      ],
    },
    "products/web": {
      entry: [
        "client-fixture/entry.tsx",
        "client-fixture/vite.config.ts",
        "client-live-root-view/entry.tsx",
        "client-live-root-view/vite.config.ts",
      ],
    },
  },
}

export default config
