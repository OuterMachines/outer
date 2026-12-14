import * as stylexUnpluginModule from "@stylexjs/unplugin/vite"
import react from "@vitejs/plugin-react"
import * as babelPluginReactCompilerModule from "babel-plugin-react-compiler"
import { Option, Predicate, Schema } from "effect"
import { Features } from "lightningcss"
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { dirname, isAbsolute, join, relative, sep } from "node:path"
import process from "node:process"
import { fileURLToPath } from "node:url"
import type { Options as ReactPluginOptions } from "@vitejs/plugin-react"
import type { Plugin, PluginOption, Rollup, UserConfig } from "vite"

type ReactBabelOptions = Extract<
  NonNullable<ReactPluginOptions["babel"]>,
  { plugins?: unknown }
>
type ReactBabelPluginItems = NonNullable<ReactBabelOptions["plugins"]>
type ModuleInteropSource =
  | typeof stylexUnpluginModule
  | typeof babelPluginReactCompilerModule
const ModuleDefaultWrapperSchema = Schema.Struct({
  default: Schema.Unknown,
})

/**
 * Both upstream modules publish CommonJS with a Babel-style `default`
 * property, so the picked value differs between Node, Bun, and esbuild
 * module interop. Unwrap until the actual export is reached.
 */
const unwrapModuleDefault = (module: ModuleInteropSource): object => {
  let current: object = module
  while (true) {
    const wrapper = Schema.decodeUnknownOption(ModuleDefaultWrapperSchema)(
      current,
    )
    if (Option.isNone(wrapper)) return current
    const candidate = wrapper.value.default
    if (
      candidate === current ||
      (!Predicate.isObject(candidate) && !Predicate.isFunction(candidate))
    ) {
      return current
    }
    current = candidate
  }
}

// SAFETY: The upstream CommonJS Babel plugin is unwrapped at its single interop boundary and consumed only as a React Babel plugin item.
const babelPluginReactCompiler = unwrapModuleDefault(
  babelPluginReactCompilerModule,
) as ReactBabelPluginItems[number]

/**
 * Canonical Vite wiring for the new React client's styling pipeline.
 *
 * `@stylexjs/unplugin` is the sole StyleX grammar, static-value, and
 * extraction authority. Production Web and Desktop builds emit
 * `@outer/ui-react/styles.css` plus StyleX extraction as exactly one
 * `assets/outer-client-[hash].css` asset; development entries load
 * `/virtual:stylex.css` and `virtual:stylex:runtime` exactly once. Both the
 * new-client web config and the electron-vite renderer section must compose
 * their pipelines through this module so the two builds share one exact
 * StyleX contract.
 */

/**
 * The exact production CSS asset identity for the new React client. The
 * boundary admits exactly one asset of this shape and nothing else.
 */
export const outerClientCssAssetFileNamePattern =
  /^assets\/outer-client-[\w-]{8,}\.css$/

/**
 * The exact `cssInjectionTarget` predicate shared by Web and Desktop: it
 * accepts only the single hashed `assets/outer-client-[hash].css` asset.
 */
export const isOuterClientCssAssetFileName = (fileName: string): boolean =>
  outerClientCssAssetFileNamePattern.test(fileName)

export interface OuterClientStylexOptionsInput {
  /**
   * Workspace root used by the StyleX compiler's deterministic module
   * resolution. Both product pipelines must pass the same repository root.
   */
  readonly rootDir: string
  /**
   * True only for the development server (`command === "serve"`).
   */
  readonly dev?: boolean
}

/**
 * This package authors its StyleX modules behind its own `#…stylex` subpath
 * imports. The StyleX compiler resolves those imports independently of Vite,
 * so both resolvers consume this one closed source roster. This prevents a
 * built package's default import condition from giving the compiler a second
 * physical identity for the same private module.
 */
const presentationPackageRoot = fileURLToPath(new URL("../", import.meta.url))
const presentationStylexModuleDir = join(presentationPackageRoot, "src")
const presentationStylexSourceEntries = [
  [
    "#components/question-card/question-card.stylex",
    join(
      presentationStylexModuleDir,
      "components/question-card/question-card.stylex.ts",
    ),
  ],
  [
    "#components/config-draft-card/config-draft-card.stylex",
    join(
      presentationStylexModuleDir,
      "components/config-draft-card/config-draft-card.stylex.ts",
    ),
  ],
  [
    "#icons/outer-logo/outer-logo.stylex",
    join(presentationStylexModuleDir, "icons/outer-logo/outer-logo.stylex.ts"),
  ],
  [
    "#components/activity-group/activity-group.stylex",
    join(
      presentationStylexModuleDir,
      "components/activity-group/activity-group.stylex.ts",
    ),
  ],
  [
    "#components/activity-list-item/activity-list-item.stylex",
    join(
      presentationStylexModuleDir,
      "components/activity-list-item/activity-list-item.stylex.ts",
    ),
  ],
  [
    "#components/activity-table/activity-table.stylex",
    join(
      presentationStylexModuleDir,
      "components/activity-table/activity-table.stylex.ts",
    ),
  ],
  [
    "#components/attachment-tray/attachment-tray.stylex",
    join(
      presentationStylexModuleDir,
      "components/attachment-tray/attachment-tray.stylex.ts",
    ),
  ],
  [
    "#components/attachment/attachment.stylex",
    join(
      presentationStylexModuleDir,
      "components/attachment/attachment.stylex.ts",
    ),
  ],
  [
    "#components/avatar/avatar.stylex",
    join(presentationStylexModuleDir, "components/avatar/avatar.stylex.ts"),
  ],
  [
    "#components/button/button.stylex",
    join(presentationStylexModuleDir, "components/button/button.stylex.ts"),
  ],
  [
    "#components/code-snippet/code-snippet.stylex",
    join(
      presentationStylexModuleDir,
      "components/code-snippet/code-snippet.stylex.ts",
    ),
  ],
  [
    "#components/copyable-code/copyable-code.stylex",
    join(
      presentationStylexModuleDir,
      "components/copyable-code/copyable-code.stylex.ts",
    ),
  ],
  [
    "#components/composer/composer.stylex",
    join(presentationStylexModuleDir, "components/composer/composer.stylex.ts"),
  ],
  [
    "#components/markdown/markdown.stylex",
    join(presentationStylexModuleDir, "components/markdown/markdown.stylex.ts"),
  ],
  [
    "#components/space-thread-pane/space-thread-pane.stylex",
    join(
      presentationStylexModuleDir,
      "components/space-thread-pane/space-thread-pane.stylex.ts",
    ),
  ],
  [
    "#components/space-thread-pane/space-thread-skeleton.stylex",
    join(
      presentationStylexModuleDir,
      "components/space-thread-pane/space-thread-skeleton.stylex.ts",
    ),
  ],
  [
    "#components/task-brief/task-brief.stylex",
    join(
      presentationStylexModuleDir,
      "components/task-brief/task-brief.stylex.ts",
    ),
  ],
  [
    "#components/settings-panel/settings-panel.stylex",
    join(
      presentationStylexModuleDir,
      "components/settings-panel/settings-panel.stylex.ts",
    ),
  ],
  [
    "#components/lightbox/lightbox.stylex",
    join(presentationStylexModuleDir, "components/lightbox/lightbox.stylex.ts"),
  ],
  [
    "#components/segmented-control/segmented-control.stylex",
    join(
      presentationStylexModuleDir,
      "components/segmented-control/segmented-control.stylex.ts",
    ),
  ],
  [
    "#components/root-row/root-row.stylex",
    join(presentationStylexModuleDir, "components/root-row/root-row.stylex.ts"),
  ],
  [
    "#components/logo-loader/logo-loader.stylex",
    join(
      presentationStylexModuleDir,
      "components/logo-loader/logo-loader.stylex.ts",
    ),
  ],
  [
    "#components/collapse-transition/collapse-transition.stylex",
    join(
      presentationStylexModuleDir,
      "components/collapse-transition/collapse-transition.stylex.ts",
    ),
  ],
  [
    "#components/settings-page/settings-page.stylex",
    join(
      presentationStylexModuleDir,
      "components/settings-page/settings-page.stylex.ts",
    ),
  ],
  [
    "#components/settings-account-card/settings-account-card.stylex",
    join(
      presentationStylexModuleDir,
      "components/settings-account-card/settings-account-card.stylex.ts",
    ),
  ],
  [
    "#components/settings-sidebar/settings-sidebar.stylex",
    join(
      presentationStylexModuleDir,
      "components/settings-sidebar/settings-sidebar.stylex.ts",
    ),
  ],
  [
    "#components/plugin-mark/plugin-mark.stylex",
    join(
      presentationStylexModuleDir,
      "components/plugin-mark/plugin-mark.stylex.ts",
    ),
  ],
  [
    "#components/setup-screen/setup-screen.stylex",
    join(
      presentationStylexModuleDir,
      "components/setup-screen/setup-screen.stylex.ts",
    ),
  ],
  [
    "#components/setup-list/setup-list.stylex",
    join(
      presentationStylexModuleDir,
      "components/setup-list/setup-list.stylex.ts",
    ),
  ],
  [
    "#components/setup-section/setup-section.stylex",
    join(
      presentationStylexModuleDir,
      "components/setup-section/setup-section.stylex.ts",
    ),
  ],
  [
    "#components/setup-choice-row/setup-choice-row.stylex",
    join(
      presentationStylexModuleDir,
      "components/setup-choice-row/setup-choice-row.stylex.ts",
    ),
  ],
  [
    "#components/color-swatch-picker/color-swatch-picker.stylex",
    join(
      presentationStylexModuleDir,
      "components/color-swatch-picker/color-swatch-picker.stylex.ts",
    ),
  ],
  [
    "#components/plugin-card/plugin-card.stylex",
    join(
      presentationStylexModuleDir,
      "components/plugin-card/plugin-card.stylex.ts",
    ),
  ],
  [
    "#components/folder-card/folder-card.stylex",
    join(
      presentationStylexModuleDir,
      "components/folder-card/folder-card.stylex.ts",
    ),
  ],
  [
    "#components/form-dialog/form-dialog.stylex",
    join(
      presentationStylexModuleDir,
      "components/form-dialog/form-dialog.stylex.ts",
    ),
  ],
  [
    "#components/folder-table/folder-table.stylex",
    join(
      presentationStylexModuleDir,
      "components/folder-table/folder-table.stylex.ts",
    ),
  ],
  [
    "#components/marketplace-section/marketplace-section.stylex",
    join(
      presentationStylexModuleDir,
      "components/marketplace-section/marketplace-section.stylex.ts",
    ),
  ],
  [
    "#components/marketplace-page/marketplace-page.stylex",
    join(
      presentationStylexModuleDir,
      "components/marketplace-page/marketplace-page.stylex.ts",
    ),
  ],
  [
    "#components/section-sidebar/section-sidebar.stylex",
    join(
      presentationStylexModuleDir,
      "components/section-sidebar/section-sidebar.stylex.ts",
    ),
  ],
  [
    "#components/appearance-cards/appearance-cards.stylex",
    join(
      presentationStylexModuleDir,
      "components/appearance-cards/appearance-cards.stylex.ts",
    ),
  ],
  [
    "#components/theme-swatches/theme-swatches.stylex",
    join(
      presentationStylexModuleDir,
      "components/theme-swatches/theme-swatches.stylex.ts",
    ),
  ],
  [
    "#components/settings-group/settings-group.stylex",
    join(
      presentationStylexModuleDir,
      "components/settings-group/settings-group.stylex.ts",
    ),
  ],
  [
    "#components/settings-row/settings-row.stylex",
    join(
      presentationStylexModuleDir,
      "components/settings-row/settings-row.stylex.ts",
    ),
  ],
  [
    "#components/content-pane/content-pane.stylex",
    join(
      presentationStylexModuleDir,
      "components/content-pane/content-pane.stylex.ts",
    ),
  ],
  [
    "#components/date-separator/date-separator.stylex",
    join(
      presentationStylexModuleDir,
      "components/date-separator/date-separator.stylex.ts",
    ),
  ],
  [
    "#components/delegation-report/delegation-report.stylex",
    join(
      presentationStylexModuleDir,
      "components/delegation-report/delegation-report.stylex.ts",
    ),
  ],
  [
    "#components/detail-row/detail-row.stylex",
    join(
      presentationStylexModuleDir,
      "components/detail-row/detail-row.stylex.ts",
    ),
  ],
  [
    "#components/detail-section/detail-section.stylex",
    join(
      presentationStylexModuleDir,
      "components/detail-section/detail-section.stylex.ts",
    ),
  ],
  [
    "#components/disclosure/disclosure.stylex",
    join(
      presentationStylexModuleDir,
      "components/disclosure/disclosure.stylex.ts",
    ),
  ],
  [
    "#components/dock-prompt/dock-prompt.stylex",
    join(
      presentationStylexModuleDir,
      "components/dock-prompt/dock-prompt.stylex.ts",
    ),
  ],
  [
    "#components/empty-state/empty-state.stylex",
    join(
      presentationStylexModuleDir,
      "components/empty-state/empty-state.stylex.ts",
    ),
  ],
  [
    "#components/not-found-page/not-found-page.stylex",
    join(
      presentationStylexModuleDir,
      "components/not-found-page/not-found-page.stylex.ts",
    ),
  ],
  [
    "#components/execution-branch/execution-branch.stylex",
    join(
      presentationStylexModuleDir,
      "components/execution-branch/execution-branch.stylex.ts",
    ),
  ],
  [
    "#components/filter-bar/filter-bar.stylex",
    join(
      presentationStylexModuleDir,
      "components/filter-bar/filter-bar.stylex.ts",
    ),
  ],
  [
    "#components/icon-button/icon-button.stylex",
    join(
      presentationStylexModuleDir,
      "components/icon-button/icon-button.stylex.ts",
    ),
  ],
  [
    "#components/inspector-footer/inspector-footer.stylex",
    join(
      presentationStylexModuleDir,
      "components/inspector-footer/inspector-footer.stylex.ts",
    ),
  ],
  [
    "#components/inspector-header/inspector-header.stylex",
    join(
      presentationStylexModuleDir,
      "components/inspector-header/inspector-header.stylex.ts",
    ),
  ],
  [
    "#components/inspector/inspector.stylex",
    join(
      presentationStylexModuleDir,
      "components/inspector/inspector.stylex.ts",
    ),
  ],
  [
    "#components/keyboard-legend/keyboard-legend.stylex",
    join(
      presentationStylexModuleDir,
      "components/keyboard-legend/keyboard-legend.stylex.ts",
    ),
  ],
  [
    "#components/message/message.stylex",
    join(presentationStylexModuleDir, "components/message/message.stylex.ts"),
  ],
  [
    "#components/monitor-header/monitor-header.stylex",
    join(
      presentationStylexModuleDir,
      "components/monitor-header/monitor-header.stylex.ts",
    ),
  ],
  [
    "#components/navigation-row/navigation-row.stylex",
    join(
      presentationStylexModuleDir,
      "components/navigation-row/navigation-row.stylex.ts",
    ),
  ],
  [
    "#components/outcome-summary/outcome-summary.stylex",
    join(
      presentationStylexModuleDir,
      "components/outcome-summary/outcome-summary.stylex.ts",
    ),
  ],
  [
    "#components/preview-viewport/preview-viewport.stylex",
    join(
      presentationStylexModuleDir,
      "components/preview-viewport/preview-viewport.stylex.ts",
    ),
  ],
  [
    "#components/popup-menu/popup-menu.stylex",
    join(
      presentationStylexModuleDir,
      "components/popup-menu/popup-menu.stylex.ts",
    ),
  ],
  [
    "#components/property-list/property-list.stylex",
    join(
      presentationStylexModuleDir,
      "components/property-list/property-list.stylex.ts",
    ),
  ],
  [
    "#components/quote-chip/quote-chip.stylex",
    join(
      presentationStylexModuleDir,
      "components/quote-chip/quote-chip.stylex.ts",
    ),
  ],
  [
    "#components/reply-preview/reply-preview.stylex",
    join(
      presentationStylexModuleDir,
      "components/reply-preview/reply-preview.stylex.ts",
    ),
  ],
  [
    "#components/row-action-reveal/row-action-reveal.stylex",
    join(
      presentationStylexModuleDir,
      "components/row-action-reveal/row-action-reveal.stylex.ts",
    ),
  ],
  [
    "#components/scope-trigger/scope-trigger.stylex",
    join(
      presentationStylexModuleDir,
      "components/scope-trigger/scope-trigger.stylex.ts",
    ),
  ],
  [
    "#components/scroll-area/scroll-area.stylex",
    join(
      presentationStylexModuleDir,
      "components/scroll-area/scroll-area.stylex.ts",
    ),
  ],
  [
    "#components/search-field/search-field.stylex",
    join(
      presentationStylexModuleDir,
      "components/search-field/search-field.stylex.ts",
    ),
  ],
  [
    "#components/search-trigger/search-trigger.stylex",
    join(
      presentationStylexModuleDir,
      "components/search-trigger/search-trigger.stylex.ts",
    ),
  ],
  [
    "#components/separator/separator.stylex",
    join(
      presentationStylexModuleDir,
      "components/separator/separator.stylex.ts",
    ),
  ],
  [
    "#components/shortcut-hint/shortcut-hint.stylex",
    join(
      presentationStylexModuleDir,
      "components/shortcut-hint/shortcut-hint.stylex.ts",
    ),
  ],
  [
    "#components/shortcut-recorder/shortcut-recorder.stylex",
    join(
      presentationStylexModuleDir,
      "components/shortcut-recorder/shortcut-recorder.stylex.ts",
    ),
  ],
  [
    "#components/space-switcher/space-switcher.stylex",
    join(
      presentationStylexModuleDir,
      "components/space-switcher/space-switcher.stylex.ts",
    ),
  ],
  [
    "#components/sidebar/sidebar.stylex",
    join(presentationStylexModuleDir, "components/sidebar/sidebar.stylex.ts"),
  ],
  [
    "#components/sidebar-resize-handle/sidebar-resize-handle.stylex",
    join(
      presentationStylexModuleDir,
      "components/sidebar-resize-handle/sidebar-resize-handle.stylex.ts",
    ),
  ],
  [
    "#components/stack/stack.stylex",
    join(presentationStylexModuleDir, "components/stack/stack.stylex.ts"),
  ],
  [
    "#components/status-badge/status-badge.stylex",
    join(
      presentationStylexModuleDir,
      "components/status-badge/status-badge.stylex.ts",
    ),
  ],
  [
    "#components/status-indicator/status-indicator.stylex",
    join(
      presentationStylexModuleDir,
      "components/status-indicator/status-indicator.stylex.ts",
    ),
  ],
  [
    "#components/surface/surface.stylex",
    join(presentationStylexModuleDir, "components/surface/surface.stylex.ts"),
  ],
  [
    "#components/tabs/tabs.stylex",
    join(presentationStylexModuleDir, "components/tabs/tabs.stylex.ts"),
  ],
  [
    "#components/task-bubble/task-bubble.stylex",
    join(
      presentationStylexModuleDir,
      "components/task-bubble/task-bubble.stylex.ts",
    ),
  ],
  [
    "#components/text/text.stylex",
    join(presentationStylexModuleDir, "components/text/text.stylex.ts"),
  ],
  [
    "#components/timeline-event/timeline-event.stylex",
    join(
      presentationStylexModuleDir,
      "components/timeline-event/timeline-event.stylex.ts",
    ),
  ],
  [
    "#components/title-trigger/title-trigger.stylex",
    join(
      presentationStylexModuleDir,
      "components/title-trigger/title-trigger.stylex.ts",
    ),
  ],
  [
    "#components/transcript/transcript.stylex",
    join(
      presentationStylexModuleDir,
      "components/transcript/transcript.stylex.ts",
    ),
  ],
  [
    "#components/window-background/window-background.stylex",
    join(
      presentationStylexModuleDir,
      "components/window-background/window-background.stylex.ts",
    ),
  ],
  [
    "#components/workspace-layout/workspace-layout.stylex",
    join(
      presentationStylexModuleDir,
      "components/workspace-layout/workspace-layout.stylex.ts",
    ),
  ],
  [
    "#components/navigation-rail/navigation-rail.stylex",
    join(
      presentationStylexModuleDir,
      "components/navigation-rail/navigation-rail.stylex.ts",
    ),
  ],
  [
    "#icons/icon-frame/icon-frame.stylex",
    join(presentationStylexModuleDir, "icons/icon-frame/icon-frame.stylex.ts"),
  ],
  [
    "#internal/presentation/activity.stylex",
    join(
      presentationStylexModuleDir,
      "internal/presentation/activity.stylex.ts",
    ),
  ],
  [
    "#internal/presentation/conversation.stylex",
    join(
      presentationStylexModuleDir,
      "internal/presentation/conversation.stylex.ts",
    ),
  ],
  [
    "#internal/presentation/primitives.stylex",
    join(
      presentationStylexModuleDir,
      "internal/presentation/primitives.stylex.ts",
    ),
  ],
  [
    "#theme-vars.stylex",
    join(presentationStylexModuleDir, "theme-vars.stylex.ts"),
  ],
  [
    "#theme-region.stylex",
    join(presentationStylexModuleDir, "theme-region.stylex.ts"),
  ],
  [
    "#theme-preview.stylex",
    join(presentationStylexModuleDir, "theme-preview.stylex.ts"),
  ],
  [
    "#theme-profile-editor.stylex",
    join(presentationStylexModuleDir, "theme-profile-editor.stylex.ts"),
  ],
  [
    "#theme-selection-controls.stylex",
    join(presentationStylexModuleDir, "theme-selection-controls.stylex.ts"),
  ],
  [
    "#ui-document.stylex",
    join(presentationStylexModuleDir, "ui-document.stylex.ts"),
  ],
] as const
const presentationStylexSourceBySpecifier = new Map<string, string>(
  presentationStylexSourceEntries,
)
const presentationStylexCanonicalPathBySource = new Map<string, string>(
  presentationStylexSourceEntries.map(([, sourcePath]) => [
    sourcePath,
    relative(presentationPackageRoot, sourcePath).split(sep).join("/"),
  ]),
)

for (const [specifier, sourcePath] of presentationStylexSourceEntries) {
  if (!existsSync(sourcePath)) {
    throw new Error(
      `The private UI React StyleX source ${specifier} is absent at ${sourcePath}.`,
    )
  }
}

const presentationStylexAliases = (): Record<string, ReadonlyArray<string>> =>
  Object.fromEntries(
    presentationStylexSourceEntries.map(([specifier, sourcePath]) => [
      specifier,
      [sourcePath],
    ]),
  )

const cleanViteModuleId = (moduleId: string): string =>
  moduleId.split(/[?#]/u, 1)[0] ?? moduleId

const resolvePresentationStylexSource = (
  importPath: string,
  _sourceFilePath: string,
  _aliases: null | undefined | Readonly<Record<string, ReadonlyArray<string>>>,
): string | void => presentationStylexSourceBySpecifier.get(importPath)

const canonicalPresentationStylexSource = (filePath: string): string => {
  const sourcePath = cleanViteModuleId(filePath)
  const canonicalPath = presentationStylexCanonicalPathBySource.get(sourcePath)
  if (canonicalPath === undefined) {
    throw new Error(
      `The StyleX compiler requested an unowned private UI React source at ${sourcePath}.`,
    )
  }
  return canonicalPath
}

const isPresentationPackageImporter = (importer: string): boolean => {
  const relativePath = relative(
    presentationPackageRoot,
    cleanViteModuleId(importer),
  )
  return (
    relativePath !== "" &&
    relativePath !== ".." &&
    !relativePath.startsWith(`..${sep}`) &&
    !isAbsolute(relativePath)
  )
}

export const resolvePresentationStylexSourceId = (
  source: string,
  importer: string | undefined,
): string | null => {
  if (importer === undefined || !isPresentationPackageImporter(importer)) {
    return null
  }
  return presentationStylexSourceBySpecifier.get(source) ?? null
}

const presentationStylexSourceResolverPlugin = (): Plugin => ({
  name: "outer-ui-react-stylex-source-resolver",
  enforce: "pre",
  resolveId: resolvePresentationStylexSourceId,
})

/**
 * The one `stylex.vite()` option set. Web and Desktop consume this exact
 * object shape; neither pipeline may restate or fork these options.
 */
export const outerClientStylexOptions = (
  input: OuterClientStylexOptionsInput,
) =>
  ({
    dev: input.dev ?? false,
    useCSSLayers: true,
    lightningcssOptions: { exclude: Features.LightDark },
    importSources: ["@stylexjs/stylex"],
    cssInjectionTarget: isOuterClientCssAssetFileName,
    aliases: presentationStylexAliases(),
    unstable_moduleResolution: {
      type: "custom",
      filePathResolver: resolvePresentationStylexSource,
      getCanonicalFilePath: canonicalPresentationStylexSource,
    },
  }) as const

type StylexUnpluginFactory = (
  options?: ReturnType<typeof outerClientStylexOptions>,
) => Plugin

const isVitePlugin = Schema.is(Schema.Struct({ name: Schema.String }))

const stylexUnpluginCandidate = unwrapModuleDefault(stylexUnpluginModule)
if (!Predicate.isFunction(stylexUnpluginCandidate)) {
  throw new Error("StyleX Vite entry is not callable.")
}
const stylexUnplugin: StylexUnpluginFactory = (options) => {
  const plugin = stylexUnpluginCandidate(options)
  if (!isVitePlugin(plugin)) {
    throw new Error("StyleX Vite entry returned an invalid plugin.")
  }
  return plugin
}

/**
 * React plugin composition for the new client: the React Compiler runs inside
 * the `@vitejs/plugin-react` Babel pass in both pipelines.
 */
export const outerClientReactBabelPlugins: Readonly<ReactBabelPluginItems> =
  Object.freeze([babelPluginReactCompiler])

export const outerClientReactOptions = (): ReactPluginOptions => ({
  babel: {
    plugins: [...outerClientReactBabelPlugins],
  },
})

/**
 * Deterministic asset naming: every stylesheet the client build emits is the
 * single `assets/outer-client-[hash].css` boundary; all other assets keep
 * Vite's default naming.
 */
export const outerClientCssAssetFileNames = (
  assetInfo: Rollup.PreRenderedAsset,
): string => {
  const names =
    assetInfo.names.length > 0
      ? assetInfo.names
      : assetInfo.name === undefined
        ? []
        : [assetInfo.name]
  return names.some((name) => name.endsWith(".css"))
    ? "assets/outer-client-[hash].css"
    : "assets/[name]-[hash][extname]"
}

/**
 * Build settings the CSS boundary requires: one merged stylesheet, named as
 * the exact client asset.
 */
export const outerClientCssBuildOptions = {
  cssCodeSplit: false,
  rollupOptions: {
    output: {
      assetFileNames: outerClientCssAssetFileNames,
    },
  },
} as const

export const outerClientCssBoundaryPluginName = "outer-client-css-boundary"

const contentHash = (source: string): string => {
  let hash = 0x811c9dc5
  for (let index = 0; index < source.length; index += 1) {
    hash ^= source.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, "0")
}

const nameCssAssetByContent = (input: {
  readonly outDir: string
  readonly cssAssetFileName: string
  readonly htmlFileNames: ReadonlyArray<string>
}) => {
  const cssPath = join(input.outDir, input.cssAssetFileName)
  const contentFileName = `assets/outer-client-${contentHash(readFileSync(cssPath, "utf8"))}.css`
  if (contentFileName === input.cssAssetFileName) return
  renameSync(cssPath, join(input.outDir, contentFileName))
  const builtName = input.cssAssetFileName.slice("assets/".length)
  const contentName = contentFileName.slice("assets/".length)
  for (const htmlFileName of input.htmlFileNames) {
    const htmlPath = join(input.outDir, htmlFileName)
    writeFileSync(
      htmlPath,
      readFileSync(htmlPath, "utf8").replaceAll(builtName, contentName),
    )
  }
}

const fallbackStylexCssPattern = /(^|\/)stylex\.css$/

const describeAssets = (fileNames: ReadonlyArray<string>): string =>
  fileNames.length === 0 ? "(none)" : fileNames.join(", ")

type OuterClientCssBoundaryPlugin = Omit<Plugin, "writeBundle"> & {
  readonly writeBundle: {
    readonly sequential: true
    readonly handler: (
      options: {
        readonly dir?: string
        readonly file?: string
      },
      bundle: Readonly<
        Record<
          string,
          {
            readonly type: "asset" | "chunk"
            readonly fileName: string
          }
        >
      >,
    ) => void
  }
}

/**
 * The production CSS gate: after StyleX extraction the bundle must contain
 * exactly one stylesheet, named `assets/outer-client-[hash].css`. A missing
 * target, an ambiguous target, or the upstream fallback `stylex.css` output
 * fails the build instead of shipping a broken boundary.
 */
export const outerClientCssBoundaryPlugin =
  (): OuterClientCssBoundaryPlugin => ({
    name: outerClientCssBoundaryPluginName,
    apply: "build",
    enforce: "post",
    writeBundle: {
      sequential: true,
      handler: (options, bundle) => {
        const cssAssetFileNames = Object.values(bundle)
          .filter(
            (entry) =>
              entry.type === "asset" && entry.fileName.endsWith(".css"),
          )
          .map((entry) => entry.fileName)
        const fallbackAssets = cssAssetFileNames.filter((fileName) =>
          fallbackStylexCssPattern.test(fileName),
        )
        if (fallbackAssets.length > 0) {
          throw new Error(
            `The client CSS boundary rejected fallback StyleX output: ${describeAssets(fallbackAssets)}. StyleX extraction must append to the single assets/outer-client-[hash].css asset.`,
          )
        }
        if (cssAssetFileNames.length === 0) {
          throw new Error(
            "The client CSS boundary found no stylesheet asset. Each client entry must import @outer/ui-react/styles.css exactly once so the build emits the single assets/outer-client-[hash].css asset.",
          )
        }
        if (cssAssetFileNames.length > 1) {
          throw new Error(
            `The client CSS boundary requires exactly one stylesheet asset but found ${String(cssAssetFileNames.length)}: ${describeAssets(cssAssetFileNames)}.`,
          )
        }
        const cssAssetFileName = cssAssetFileNames[0]
        if (
          cssAssetFileName === undefined ||
          !isOuterClientCssAssetFileName(cssAssetFileName)
        ) {
          throw new Error(
            `The client CSS boundary requires the single stylesheet asset to be named assets/outer-client-[hash].css but found ${describeAssets(cssAssetFileNames)}.`,
          )
        }
        const outDir =
          options.dir ??
          (options.file === undefined ? undefined : dirname(options.file))
        if (outDir !== undefined) {
          const fallbackPath = join(outDir, "assets", "stylex.css")
          if (existsSync(fallbackPath)) {
            throw new Error(
              `The client CSS boundary rejected fallback StyleX output written to ${fallbackPath}. StyleX extraction must append to the single assets/outer-client-[hash].css asset.`,
            )
          }
          nameCssAssetByContent({
            outDir,
            cssAssetFileName,
            htmlFileNames: Object.values(bundle)
              .filter(
                (entry) =>
                  entry.type === "asset" && entry.fileName.endsWith(".html"),
              )
              .map((entry) => entry.fileName),
          })
        }
      },
    },
  })

export interface OuterClientVitePluginsInput {
  readonly rootDir: string
  readonly dev?: boolean
}

const presentationCascadeOrderPlugin = (): Plugin => ({
  name: "outer-ui-react-cascade-order",
  transformIndexHtml: {
    order: "pre",
    handler: () => [
      {
        tag: "style",
        attrs: { "data-outer-css-layer-order": "" },
        children: "@layer reset, astryx-base, astryx-theme;",
        injectTo: "head-prepend",
      },
    ],
  },
})

/**
 * The source-resolution and StyleX compilation subset used by package-local
 * tooling that already owns its JSX transform, including Vitest.
 */
export const outerClientStylexTransformPlugins = (
  input: OuterClientVitePluginsInput,
): Array<PluginOption> => [
  presentationStylexSourceResolverPlugin(),
  stylexUnplugin(outerClientStylexOptions(input)),
  presentationCascadeOrderPlugin(),
]

/**
 * Vitest transform roster. The real StyleX compiler is retained while its
 * development HTTP-server hook is omitted: Vitest owns an in-process Vite
 * server with no HTTP close event, so installing that hook would leak the
 * upstream CSS-update interval during test teardown.
 */
export const outerClientStylexTestPlugins = (
  input: OuterClientVitePluginsInput,
): Array<PluginOption> => {
  const { configureServer, ...testStylexPlugin } = stylexUnplugin(
    outerClientStylexOptions(input),
  )
  void configureServer
  return [presentationStylexSourceResolverPlugin(), testStylexPlugin]
}

const CJK_SLICE_ENTRY =
  /^[ \t]*"[^"\n/]+\/[^"\n]*": \(\) => new URL\([^\n]*\),?[ \t]*$/gm

/**
 * `@betteroffice/fonts-cjk` lists each CJK face both as a whole `.otf.zst`
 * file and as hundreds of progressive slices. Outer's Office preview workers
 * load whole faces through `loadBundledFontBytes`, so strip the slice entries
 * before Vite emits ~27 MB of unused slice files.
 */
const wholeCjkFontsOnlyPlugin = (): Plugin => ({
  name: "outer-ui-react-whole-cjk-fonts-only",
  transform(code, id) {
    if (!/[/\\]@betteroffice[/\\]fonts-cjk[/\\]dist[/\\]index\.js$/u.test(id)) {
      return undefined
    }
    const stripped = code.replace(CJK_SLICE_ENTRY, "")
    return stripped === code ? undefined : { code: stripped, map: null }
  },
})

/**
 * Vite emits every `new URL("x.wasm", import.meta.url)` it discovers before
 * tree-shaking, which would ship BetterOffice's unused lean/preflight WASMs
 * and session workers. Drop hashed `.wasm` / `.mjs` / `.js` assets that no
 * remaining chunk or asset references.
 */
const dropUnreferencedAssetsPlugin = (): Plugin => ({
  name: "outer-ui-react-drop-unreferenced-assets",
  apply: "build",
  enforce: "post",
  generateBundle(_options, bundle) {
    const files = Object.values(bundle)
    const candidates = files
      .filter(
        (file) =>
          file.type === "asset" &&
          /\.(?:wasm|m?js)$/u.test(file.fileName) &&
          !file.names.some((name) => file.fileName.endsWith(`/${name}`)),
      )
      .map(({ fileName }) => ({
        fileName,
        name: fileName.slice(fileName.lastIndexOf("/") + 1),
        referencedBy: new Set<string>(),
      }))
    if (candidates.length === 0) return

    const suffixLength = candidates.reduce(
      (length, { name }) => Math.min(length, name.length),
      12,
    )
    const candidatesBySuffix = new Map<string, typeof candidates>()
    for (const candidate of candidates) {
      const suffix = candidate.name.slice(-suffixLength)
      const matches = candidatesBySuffix.get(suffix)
      if (matches) matches.push(candidate)
      else candidatesBySuffix.set(suffix, [candidate])
    }

    const decoder = new TextDecoder()
    for (const file of files) {
      const content = file.type === "chunk" ? file.code : file.source
      if (
        !Predicate.isString(content) &&
        !/\.(?:m?js|css|html|json|webmanifest)$/u.test(file.fileName)
      ) {
        continue
      }
      const source = Predicate.isString(content)
        ? content
        : decoder.decode(content)
      for (const match of source.matchAll(/\.(?:wasm|m?js)/gu)) {
        const end = match.index + match[0].length
        const matches = candidatesBySuffix.get(
          source.substring(end - suffixLength, end),
        )
        for (const candidate of matches ?? []) {
          if (
            candidate.fileName !== file.fileName &&
            source.endsWith(candidate.name, end)
          ) {
            candidate.referencedBy.add(file.fileName)
          }
        }
      }
    }

    let removed = true
    while (removed) {
      removed = false
      for (const candidate of candidates) {
        const referenced = Array.from(candidate.referencedBy).some(
          (fileName) => fileName in bundle,
        )
        if (referenced || !(candidate.fileName in bundle)) continue
        delete bundle[candidate.fileName]
        delete bundle[`${candidate.fileName}.map`]
        removed = true
      }
    }
  },
})

const BETTEROFFICE_DEV_EXCLUDES = [
  "@betteroffice/docx",
  "@betteroffice/pptx",
  "@betteroffice/xlsx",
  "@betteroffice/fonts",
  "@betteroffice/fonts-cjk",
] as const

/**
 * The ordered client plugin pipeline: `stylex.vite()` strictly before
 * `@vitejs/plugin-react` (composed with the React Compiler), with the CSS
 * boundary gate last.
 */
export const outerClientVitePlugins = (
  input: OuterClientVitePluginsInput,
): Array<PluginOption> => [
  ...outerClientStylexTransformPlugins(input),
  wholeCjkFontsOnlyPlugin(),
  dropUnreferencedAssetsPlugin(),
  react(outerClientReactOptions()),
  outerClientCssBoundaryPlugin(),
]

/**
 * The shared partial Vite config for the new-client web build and the
 * electron-vite renderer section. Consumers merge product-specific settings
 * (entries, servers, output directories) on top; the styling pipeline itself
 * is never restated per product.
 */
const configuredTaskHttpPort = (): number | undefined => {
  const value = process.env.OUTER_TASK_HTTP_PORT?.trim()
  if (value === undefined || !/^[0-9]+$/u.test(value)) return undefined
  const port = Number(value)
  return port >= 1 && port <= 65_535 ? port : undefined
}

export const outerClientViteConfig = (
  input: OuterClientVitePluginsInput,
): UserConfig => {
  const taskPort = input.dev ? configuredTaskHttpPort() : undefined
  return {
    assetsInclude: ["**/*.wasm"],
    optimizeDeps: {
      exclude: [...BETTEROFFICE_DEV_EXCLUDES],
    },
    worker: {
      format: "es",
      plugins: () => [
        wholeCjkFontsOnlyPlugin(),
        dropUnreferencedAssetsPlugin(),
      ],
    },
    plugins: outerClientVitePlugins(input),
    ...(taskPort === undefined ? {} : { server: { port: taskPort } }),
    build: {
      cssCodeSplit: outerClientCssBuildOptions.cssCodeSplit,
      rollupOptions: {
        output: {
          assetFileNames: outerClientCssAssetFileNames,
        },
      },
    },
  }
}
