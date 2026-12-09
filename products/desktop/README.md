# `desktop`

Electron desktop shell for Outer.

This package owns the Electron main process, renderer bootstrap, local runtime lifecycle, packaging configuration, and desktop-specific window and menu behavior.

## Repo build commands

| Command | Purpose |
| --- | --- |
| `bun run build:desktop:mac` | Rebuild the packaged macOS Electron app with electron-builder, including the native desktop renderer/UI. |

## Workspace commands

| Command | Purpose |
| --- | --- |
| `bun run dev` / `bun run dev:desktop` | Start a staged compiled Gateway and the live Constellation client (`@outer/client`) in Electron, with separate Turbo log panes. |
| `bun run dev:desktop:rebuild` | Build and select a new staged backend for the next dev launch. |
| `bun run dev:desktop:source` | Start the source Gateway and watch plugin inputs for backend development. |
| `bun run dev:desktop:fixture` | Develop the Constellation UI with isolated fixture data and no Gateway. |
| `bun run --filter=desktop build` | Build Electron main, preload, and renderer bundles. |
| `bun run --filter=desktop artifact -- --platform <mac\|linux\|win> --arch <x64\|arm64\|universal> --version <semver>` | Build a release artifact locally using the stable or beta updater channel implied by the version. |
| `bun run --filter=desktop package` | Package the desktop app locally with electron-builder. |
| `bun run --filter=desktop make` | Build distributable artifacts through electron-builder. |
| `bun run release:desktop:smoke` | Validate `outer-v*` versioning, previous-tag resolution, manifest merging, and updater asset expectations for desktop releases. |
| `bun run --filter=desktop smoke:package` | Validate the packaged app resource tree after a desktop build. |
| `bun run --filter=desktop stage:compiled-gateway` | Stage one exact platform/architecture target from `OUTER_GATEWAY_EXECUTABLE_RELEASE_ROOT` into an explicit `--resources-root` or `OUTER_DESKTOP_STAGE_RESOURCES_ROOT`. |
| `bun run --filter=desktop smoke:compiled-gateway` | Verify the executable, release catalogs, complete resource roster, and absence of Node/backend roots. |
| `bun run --filter=desktop test` | Run unit and integration tests. |
| `bunx turbo run typecheck --filter=desktop` | Run TypeScript checks through Turbo. |

## Daily development with a pinned backend

Run `bun run dev` or `bun run dev:desktop` from the repository root. The first
launch builds a complete compiled Gateway with its prepared plugins under
`.cache/outer/desktop-staged-backend/`. Later launches reuse that release,
including after backend or plugin source edits. The UI uses Vite hot reload.
This mode needs neither an installed AppImage nor a mock update server.

To pick up backend or plugin changes:

```sh
bun run dev:desktop:rebuild
```

Then stop and restart `bun run dev:desktop`. Rebuilding writes a fresh release
directory and selects it only after a successful build and verification; the
running backend and previous release are left intact. A failed rebuild keeps
the previous selection. Dev state continues to use the existing isolated dev
roots, so switching between staged and source development retains dev data.

Use `bun run dev:desktop:source` for the source Gateway and plugin watcher.
`OUTER_GATEWAY_EXECUTABLE_RELEASE_ROOT` can explicitly select an existing
compiled release for staged development; unset it before rebuilding the default
stage. The launcher verifies the selected target and executable digest before
starting. A broken selected release fails visibly instead of rebuilding silently.

## Testing installed-app updates with a live UI

Use an installed desktop build with a live renderer to work on Outer without
restarting its Gateway or preparing plugins whenever source files change. Start
the local update feed from the repository root:

```sh
bun run start:mock-update-server
```

In another terminal, launch the installed executable:

```sh
bun run dev:desktop:stable --app /absolute/path/to/Outer.AppImage
```

On macOS, pass the executable inside the installed `.app/Contents/MacOS/`
directory. On Linux, use an AppImage; unpacked desktop builds cannot install
updates. The first installed build must include this local-feed support.

The renderer runs at `http://127.0.0.1:5174/`; the packaged main process,
preload, Gateway, and plugins stay fixed. The launcher keeps Vite running when
the app exits or updates. Ctrl-C stops the renderer server; quit the desktop app
separately. Close another running instance of the same installed app before
launching this mode so it receives the development environment.

The update server binds only to `127.0.0.1:3000` and serves `release-mock/`.
`OUTER_DESKTOP_RENDERER_PORT`, `OUTER_DESKTOP_MOCK_UPDATE_SERVER_PORT`, and
`OUTER_DESKTOP_MOCK_UPDATE_SERVER_ROOT` override these defaults. Set
`OUTER_DESKTOP_UPDATE_URL` to use a different loopback HTTP feed. The installed
app keeps its normal persistent state; existing runtime/state place
overrides remain available. Source-watching development uses
`bun run dev:desktop:source`.

### Build and test a local update

Build each Gateway candidate into a fresh release directory. For Linux x64,
from the repository root:

```sh
bun run --cwd products/outer build:runtime-executable \
  --targets bun-linux-x64 \
  --runtime-targets bun-linux-x64,bun-linux-x64-musl \
  --release-version 0.10.1-beta.local.1 \
  --output-root "$PWD/.cache/outer/local-desktop-releases/0.10.1-beta.local.1"

OUTER_GATEWAY_EXECUTABLE_RELEASE_ROOT="$PWD/.cache/outer/local-desktop-releases/0.10.1-beta.local.1" \
  bun run build:desktop:candidate --platform linux --arch x64 \
  --version 0.10.1-beta.local.1
```

The artifact command writes the packaged app and electron-updater manifests to
`release-mock/` without publishing. Its version is applied to packaged metadata;
it does not change workspace package versions. Use matching Gateway and desktop
versions. For another platform, choose its Gateway/runtime targets and desktop
platform/architecture; macOS installation tests require signed update artifacts.

Install the first candidate outside `release-mock/`, then launch it with
`dev:desktop:stable`. Keep the installed AppImage at a fixed path, such as
`~/Applications/Outer.AppImage`, so update installation can replace it in place.
Build a newer candidate, such as `0.10.1-beta.local.2`, into a new Gateway release
directory and the same update feed. Select the Beta update channel for these
prerelease versions in the desktop's **Updates** menu, then choose **Check for
Updates…** to download and install through the app.
Only expose the feed after the candidate build has completed; keep the feed and
renderer terminals running during installation.

Installation stops the matching, owned local Gateway through its compiled CLI
before replacing the desktop app. The relaunched app starts its newly bundled
Gateway. This interrupts active work, so install when Tasks are idle. A reported
installer failure attempts to restart the previous Gateway. This is not a
transactional rollback of application data or a database migration test harness.

The local feed takes precedence over GitHub credentials. Renderer HMR permits
updates only with an explicitly configured local feed and a packaged app; it
does not enable updates for source Electron development or bypass platform
signing requirements.

## Auto-update channels

- Stable desktop builds publish to the `latest` updater channel from `outer-v*` release tags.
- Beta desktop builds publish to the `beta` updater channel from prerelease `outer-v*` tags like `outer-v0.10.1-beta.20260418.42`.
- Linux in-app auto-update is supported only when the packaged app is running from an `AppImage`.
- The unified Outer dev release workflow currently builds signed macOS artifacts only. Windows/Linux updater support stays in the codebase for a later release pipeline rollout.

## Private GitHub release feeds

- At runtime, set `OUTER_DESKTOP_UPDATE_GITHUB_TOKEN` or `GH_TOKEN` to force `electron-updater` to use the authenticated GitHub API feed (`private: true`) instead of the public releases feed.
- This is what allows desktop updates to work if the release repository is private.

## Code signing

- macOS release builds are expected to run as signed builds with an imported signing certificate plus Apple notarization credentials (`APPLE_SIGN_IDENTITY`, then either a `notarytool` keychain profile named by `APPLE_KEYCHAIN_PROFILE` or `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD` and `APPLE_TEAM_ID`).
- Windows release builds can opt into Azure Trusted Signing later when the release job provides `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET`, `AZURE_TRUSTED_SIGNING_ENDPOINT`, `AZURE_TRUSTED_SIGNING_ACCOUNT_NAME`, `AZURE_TRUSTED_SIGNING_CERTIFICATE_PROFILE_NAME`, and `AZURE_TRUSTED_SIGNING_PUBLISHER_NAME`.
- Local or unsigned CI builds can skip signing by omitting the `--signed` flag when running `bun run --filter=desktop artifact -- ...`.

## Key areas

- `src/main/` - Electron main process, IPC handlers, window management, and local server orchestration
- `src/renderer/` - renderer bootstrap for the shared UI
- `assets/` - packaging assets such as DMG backgrounds
- `electron.vite.config.ts` - Electron bundle and renderer build configuration
- `electron-builder.config.ts` - Desktop packaging and publishing configuration

## Related packages

- `packages/client` provides the Constellation application mounted by desktop development and packaged builds.
- `packages/ui-react` provides shared React presentation components and themes.
- `src/shared/desktop-window.ts` owns desktop route contracts; `assets/app-icons/` owns desktop icons.
- [`@outer/sdk`](../sdk/README.md) provides the local server helpers used by the desktop shell.
- `packages/distro` produces the compiled Gateway release target selected by
  the desktop platform-service adapter.

## Compiled Gateway resource

- Desktop packages `Contents/Resources/gateway`, not a Distro source/package
  mirror. Its host-target manifest binds every file and the exact compiled
  executable digest.
- Staged development starts the compiled Gateway alongside
  the Constellation window. The window shows startup progress immediately,
  then opens onboarding or restores the saved connection after the shared
  Gateway pointer and readiness endpoint become ready. Startup failures remain
  visible with a retry action.
  The root launcher supplies one fresh bootstrap secret to the Gateway and
  Electron main process for that launch. Run `bun run dev:desktop` from the
  repository root to establish this shared connection. Turbo owns them as separate
  persistent tasks and exposes independent Gateway and Desktop log panes. The
  Gateway task runs the selected release without watching source or preparing
  plugins. Use `dev:desktop:rebuild` and restart to activate backend changes.
  Source development (`dev:desktop:source`) prepares missing or stale product
  plugin artifacts and watches plugin inputs. Its native Runtime Packs are
  built on first launch and cached against backend
  workspace dependencies, native helper sources, build inputs, and the Bun/Node
  toolchain under `.cache/outer/desktop-runtime-releases`. Standalone client UI
  edits, tests, logs, and generated build outputs do not invalidate this cache.
  Repeated launches print `Reusing cached native Runtime Packs`. An explicit
  `OUTER_GATEWAY_EXECUTABLE_RELEASE_ROOT` selects an existing release instead.
  First-run setup is a Constellation Surface in `packages/client`; Electron
  retains credentials in system-encrypted storage and saves recovery files.
  The authenticated application loads the Gateway's Space catalog and opens
  the default Space. The Space transcript adapter and first-run fleet computer
  enrollment are still pending integration; fixture content is available only
  through `dev:desktop:fixture`.
- Desktop keeps shell state and backend data apart. Shell-owned state is
  scoped by application identifier under the platform application-data root
  (`ai.outer.desktop` for packaged builds and
  `ai.outer.desktop.dev` for development). Backend data uses XDG-style Outer
  roots: `~/.local/share/outer`, `~/.config/outer`, `~/.cache/outer`, and
  `~/.local/state/outer` by default. Packaged runtime data lives under
  `~/.local/share/outer/runtime`; development uses the fully isolated
  `~/.local/share/outer/runtime-dev` substrate. The corresponding place
  variables remain explicit overrides.
- Packaging requires `OUTER_GATEWAY_EXECUTABLE_RELEASE_ROOT` and preserves the
  digest-bound compiled Gateway admission path.
- `products/desktop/resources/backend/` and
  `products/desktop/resources/node/` are retired and must remain absent. Desktop
  does not read them, packaging does not copy them, and release smokes reject
  their presence.
