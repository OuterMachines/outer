# AGENTS.md

This file provides guidance to coding agents working in this repository.

## Project overview

Outer is a Bun workspaces monorepo for a local distributed-intelligence runtime:
shared app UI, web and desktop shells, gateway contracts, the default product
runtime, sandboxed invocation execution, spaces, workflows, plugins, and SDKs.

Primary packages and products:

- `@outer/client` (`packages/client/`) - shared Constellation application used by web and desktop
- `@outer/ui-react` (`packages/ui-react/`) - shared React presentation components
- `@outer/web` (`products/web/`) - Vite web shell for the shared renderer
- `desktop` (`products/desktop/`) - Electron shell for the shared renderer
- `@outer/product-outer` (`products/outer/`) - concrete Outer product identity,
  prepared-plugin roster, dependencies, and entrypoint
- `@outer/distro` (`packages/distro/`) - generic product runtime and gateway
  distribution mechanics
- `@outer/gate` (`packages/gate/`) - gateway contracts, socket payloads, and
  cross-boundary ABI
- `@outer/sdk` (`packages/sdk/`) - client SDK and Gateway HTTP transport
- `@outer/invocation-runtime` (`packages/invocation-runtime/`) - sandbox-side
  invocation runtime
- `@outer/services` (`packages/services/`) - shared service and protocol
  contracts
- `@outer/spaces` (`packages/spaces/`) - declarative space module primitives
- `@outer/authoring` (`packages/authoring/`) - plugin authoring SDK
- `@outer/processor` (`packages/processor/`) - Processor and tool authoring SDK
- `@outermachines/flauxde` (`packages/flauxde/`) - flauxde, the scripted model
  server scenarios run harnesses against, also published on its own, so it
  imports nothing from Outer
- `@outermachines/cryo` (`packages/cryo/`) - cryo, the confined, resumable
  QuickJS-NG WebAssembly sandbox and CLI used by `@outer/tool-program-runtime`
  and published on its own, so it imports nothing from Outer
- `capabilities/plugins/*` - first-party and example capability plugins

Package manager is **Bun**. Build, test, and generation scripts rely on Bun
workspace orchestration. Bun launches package executables and Vitest; a separate
Node installation must not be required.

### Tests are end-to-end only

- Only end-to-end tests are permitted. Do not add or restore unit tests,
  component tests, isolated service tests, mocked integration tests, or tests
  that merely check source text or implementation details.
- A test must drive the real application through a supported public boundary:
  the environment driver, CLI, HTTP or socket API, official SDK, or user
  interface. Exercise the actual runtime, persistence, plugins, and sandbox
  involved in the behavior being verified.
- Backend scenarios use the verification and investigation operations provided
  by `packages/environment-driver`. Keep reusable scenarios with the owning
  product or plugin. Scenarios must use the same supported operations as an
  interactive investigation; do not expose private runtime services for tests.
- Model-driven scenarios run the real harness against
  `packages/flauxde`. Controlled external services may make a
  scenario deterministic; do not replace Outer's scheduler, database, tool
  execution, permission checks, or sandbox with mocks or stand-ins.
- Assert observable outcomes independently: public Task state, persisted
  artifacts, files, process behavior, or rendered UI. A mocked call count or
  the model's claim that an action succeeded is not acceptance evidence.
- Do not recreate deleted unit-test suites under an end-to-end filename or
  move them into a scenario directory. Existing test infrastructure does not
  create an exception to this policy.
- A scenario is committed for one of three reasons only: it is the acceptance
  journey of a feature on the feature map that has none; it guards against a
  fault that reached main or a person; or it is one of the budget guards the
  map names. Everything else that proves a change is a verification: written
  for the task outside the repository, run on the base and on the head, kept
  with the task's report, and never committed.

All previous test suites have been removed. Add a runner command and CI job only
when introducing a new end-to-end scenario that follows this policy. Do not add
an empty test command or report an absent suite as passing. Static lint, typecheck,
and build checks remain required.

### End-to-end test runners

- New TypeScript end-to-end tests use Vitest through `@effect/vitest`. Bun may
  launch Vitest, but Bun's native test runner is not the repository test authority.
- Declare each new end-to-end runner in its owning package. Use `bun run test`
  only when that package declares it. Never shorten it to `bun test`; those
  commands select different runners.
- Do not use `bun test` unless the test imports `bun:test` and its owning package
  explicitly declares Bun's native runner.
- For focused Bun-dependent tests, use the owning package's Vitest configuration
  with `bun x --bun vitest run ...`. Prefer the owning package script whenever
  it already supplies the correct runtime, working directory, and configuration.
- Script tests also use Vitest through Bun. Do not introduce `node --test`
  launchers or a dependency on a separately installed Node executable.

### Verifying a change

- Before reporting a backend change as done, prove it by following
  `docs/verification/SKILL.md`. It holds the rules that keep the owner's
  computer safe, so a brief does not repeat them.
- `docs/verification/features/README.md` is the map of what the backend does
  for a person; each feature's page says how to drive it.

## Commands

### Root

- `bun run dev:web` - Start the host runtime plus Vite web shell (prepares native
  Runtime Packs before booting the Gateway, which is slow and may fail inside
  sandboxed Tasks)
- `bun run --cwd products/web dev:client-fixture` (alias `dev:react`;
  `dev:onboarding` for onboarding) - Start the standalone Vite client fixture
  with no Gateway or native Runtime Packs; prefer this for UI-only demos,
  recordings, and interaction checks when a live Gateway is not needed
- `bun run dev:desktop` - Start Electron desktop app through the root dev runner
  and Turbo UI
- `bun run dev:docs` - Start the Astro/Starlight docs site
- `bun run build` - Build the workspace through Turbo
- `bun run typecheck` - Run package typechecks through Turbo
- `bun run start` - Preview the production web bundle
- `bun run lint` - Run Oxfmt and Oxlint checks
- `bun run format` - Auto-format code with Oxfmt
- `bun run generate:sdk` - Regenerate the Gateway OpenAPI document, the SDK's
  HTTP transport and the API inventory
- `bun run release:local` - Build what the app ships, the signed Mac app and
  the Linux AppImage and .deb with their Gateways, as a local dev build and
  publish it to the local release feed folder, with the place packages a
  joining machine installs (in the feed's `download/outer-v<version>/`, for
  this computer's system and for Linux arm64 and x64, which it always
  compiles), and
  with the Linux Gateway a hosted
  computer installs and updates to (`outer-hosted-gateway-<version>-<target>.tar.gz`
  for arm64 and x64), which the build's release catalog names; `-- --no-linux`
  builds the Mac app alone, and that build can install no hosted computer. The build carries models.dev's current prices, or the checkout's
  if models.dev can't be reached, and leaves the checkout's table as it was. It
  stops before building when the feed's plugins or VM runtime
  packs no longer fit this app, naming `release:local:plugins`. A local build
  is made for speed where a public one is made for proof: each Gateway target
  is compiled once and the targets together (`release:publish` compiles each
  twice and refuses a difference), the hosted Gateways and the desktop apps
  are built at the same time, and the Mac app is signed without a timestamp
  and without a signature of its own on each Chromium `locale.pak`, which the
  framework's signature already seals
- `bun run release:local:plugins` - Build the whole plugin marketplace: every
  plugin the app does not ship, and on a Mac the VM runtime packs those plugins
  download (the Apple Virtualization pack, the macOS VM's setup tools and
  Firecracker's arm64 and x64 files, built in Docker). A VM pack whose inputs
  (its plugin, the VM and runtime contracts it speaks, the release scripts,
  Bun and the pinned versions) match its last published build is reused,
  whatever else the Gateway changed; no VM image holds Outer's exec server or
  runtime, so building the packs needs no Gateway build. A pack that is built
  again still takes its guest image from the feed, the Apple Linux disk or a
  Firecracker root disk, when what that image's Docker build is given and the
  plugin files that build it are unchanged, and the packs are built at the
  same time; `-- --force-vm` rebuilds every pack and image and `-- --no-vm` publishes the plugins
  alone. `-- --exclude <plugin id>`, repeatable, leaves that plugin out of the
  marketplace; `--exclude place-firecracker` also skips the
  Firecracker pack, and the feed keeps the one it already has;
  `-- --root <folder>` publishes into that folder instead of the local feed
- `bun run release:local:all` - Run `release:local:plugins`, then
  `release:local`, stopping if the first fails. Flags reach both, and each
  reads only its own: `-- --no-vm --no-linux`, or
  `-- --no-linux --exclude place-firecracker` for the Mac app
  and a marketplace without Firecracker
- `bun run release:publish -- beta` - Cut and publish a beta entirely on this
  Mac; no CI workflow publishes. It checks every
  prerequisite before changing anything, the published plugin catalog fitting
  this app among them, commits the store and contract seals
  and models.dev's current prices only when they changed (the version is never
  committed), and builds that commit in a temporary clone as the next
  `<base>-beta.<n>` after the newest beta on the release repository
  (`-- --base <x.y.z>` starts a new base, `-- --version` names one): the
  six-target and hosted Gateways with the signed hosted note, Desktop for mac
  arm64 and x64 (signed and notarized) and Linux arm64 and x64 (AppImage and
  .deb), the native `install.sh` archives, the place packages
  `install.sh --place` installs on a machine that joins a Space
  (`outer-place-<platform>-<arch>.tar.gz`) and `install.sh` itself; its Gateways
  read plugins from the plugin repository's beta catalog, as a stable's read
  the stable one and a local build's the local feed's, so plugins follow the
  app's channel. The release page's text
  is `release-notes.md` at the repository root, written and committed before
  the release: preflight refuses it missing, empty, over 40,000 characters
  (GitHub's release feed holds the ten newest pages and hosted computers read
  at most 1 MiB of it) or the same as the previous release's notes, which
  `-- --force` publishes again. It signs
  and verifies the release manifest, asks before uploading, pushes a snapshot
  of the release's source, without `capabilities/plugins`, to the release
  repository's `beta` branch (scripts/public-mirror.md) and tags the release
  on it, publishes a
  pre-release, and pushes the tag (and a seal commit) only after it is public.
  The release repository is the setting `outerReleaseRepository` in the
  root `package.json` and the plugin repository `outerPluginRepository`; change
  them with `bun run configure:public-release-source -- --repository
  <owner/name> --plugin-repository <owner/name>`. `-- --plugin-catalog <url>`
  builds against another catalog and `-- --mirror <git destination>` pushes
  the snapshot elsewhere, both for trial runs.
  `-- --to <folder>` writes the publication into a folder laid out like
  `releases/download/<tag>/` with a `releases.atom` and the release page in
  `releases/tag/<tag>.md` instead of uploading;
  `-- --yes` skips the question; `-- --unsigned-test-build --to <folder>`
  builds the working tree with throwaway keys and no notarization
- `bun run release:publish -- stable` - Promote the newest public beta: build
  the commit its signed manifest names as `<base>` and publish it marked
  latest, with no new commit. It refuses without a public beta or when
  `<base>` is already released; `-- --from-head --version <x.y.z>` is the
  emergency cut from this checkout's commit. A promoted stable is tagged on
  its beta's snapshot commit, and once it is public the release repository's
  `main` fast-forwards to that commit (never forced) and becomes its default
  branch; `--from-head` first pushes its own snapshot to `beta`. It reads
  `release-notes.md` from this checkout, so write the stable's notes there
  first; it refuses the beta's notes unless `-- --force`
- `bun run release:notes` - List what the next beta from `HEAD` changes since
  the previous release (`-- --ref <revision>` for another commit; `-- stable`
  for promoting the newest public beta, since the previous stable;
  `-- --to <folder>` for a `release:publish -- --to` folder): the first
  sentence of each commit that changes a shipped package, product or plugin,
  without the environment driver, the scripted servers, Storybook, scenarios
  or seal commits, and whether `release-notes.md` is ready. Asked to write the
  release notes, summarise that list into `release-notes.md` as a short page
  of highlights grouped by what a person uses, not one line per commit, and
  commit it
- `bun run release:publish:plugins -- beta` - Publish the plugin marketplace
  and the VM runtime packs for beta apps, which read
  `releases/download/plugins-beta/marketplace.json` in the plugin repository.
  It builds them with `release:local:plugins -- --root <staging>` over the
  beta catalog, or the stable one before any beta
  (`OUTER_PUBLIC_PLUGINS_ROOT`, default `~/.local/share/outer-public-plugins`,
  keeps the VM packs for reuse), uploads to a new pre-release only files no
  earlier publication holds, under flat content-addressed names that the
  catalog, `provisions.json` and `firecracker.json` name by full address, and
  attaches `VM-IMAGES-NOTICE.md`. Before uploading it pushes a snapshot of
  `capabilities/plugins`, each plugin a folder at the root, less what
  `capabilities/plugins/.mirrorignore` names, to the plugin repository's `beta`
  branch and tags the pre-release on it; then it puts the catalog, those
  documents, `publication.json` (the tag, source commit and snapshot) and the
  plugins' images on the `plugins-beta` release, catalog last, and removes
  what the catalog no longer names. `-- --no-vm`, `-- --force-vm` and
  `-- --exclude <id>` go to the build; `-- --to <folder> [--base-url <url>]`
  writes a folder laid out like the repository's releases instead. Each
  upload is tried 6 times with growing waits; a publication whose upload
  still stopped is finished with `-- beta --resume <tag>`, which builds
  nothing and uploads only what that release lacks
- `bun run release:publish:plugins -- stable` - Promote the beta plugins to
  stable apps, which read `releases/latest/download/marketplace.json`, building
  nothing: a new release marked latest holds the beta catalog's builds for its
  newest Gateway contract, the builds of the previous stable contract for apps
  not yet updated, their images and the beta's documents, and names the files
  in the beta releases. It is tagged on the beta's source snapshot, which the
  plugin repository's `main` then fast-forwards to. Run it before
  `release:publish -- stable`, whose preflight refuses a stable catalog that
  does not fit the app
- `bun run release:flauxde -- --to <empty folder>` - Build flauxde's npm
  packages into a folder and publish nothing: a package per platform
  (`--targets`, by default `darwin-arm64,darwin-x64,linux-arm64,linux-x64`)
  holding the `flauxde` binary compiled with Bun, and
  `@outermachines/flauxde` with a Node launcher, the client built for Node
  with its types and `effect` at the catalog's version, with a manifest of each
  tarball's sha256 and of every file in it. `-- --publish` then publishes that
  version to `outerFlauxdeRepository` and npm, after checking that flauxde's
  files are committed, that npm has a login (`npm login`) and can stage
  (npm 11.15.0 or later on Node 22.14.0 or later) and that the main
  package's version is not on npm, and, before building, asking once whether
  to go on (`--yes` answers yes): it pushes the snapshot of `HEAD` to the
  repository's `beta`, moves `main` to it and tags `v<version>`, then
  stages the platform packages and the main package last with `--access
  public` (`npm stage publish`, which asks for no 2FA) and waits up to an
  hour while you approve them together on npmjs.com, under Staged Packages
  in your account settings, with one 2FA challenge. Run again, it skips what
  is already published or staged, so a stopped publication finishes.
  `--registry <url>` and `--mirror <bare repository>` publish elsewhere, for
  trial runs, under the mirror rule below; only npmjs.com stages, so
  `--registry` publishes directly
- `bun run release:terminals -- --to <empty folder>` - Build the terminals
  tool's npm packages into a folder and publish nothing: a package per
  platform (`--targets`, by default `darwin-arm64,darwin-x64,linux-arm64,linux-x64`,
  x64 on Bun's baseline builds) holding the `terminals` binary compiled with
  Bun, and `@outermachines/terminals` with a Node launcher, the Bun library's
  source and the agent skill, with a manifest of each tarball's sha256 and of
  every file in it
- `bun run release:publish:terminals -- beta|stable`,
  `bun run release:publish:holo -- beta|stable`,
  `bun run release:publish:cryo -- beta|stable` and
  `bun run release:publish:visor -- beta|stable` - Publish the terminals, holo,
  cryo or visor tool. All four, plus `release:flauxde` and `release:cryo`, build
  and publish through one helper: `scripts/lib/tool-packages.ts` (Bun compiles,
  platform packages, the Node launcher and library, `npm pack`) and
  `scripts/lib/tool-publication.ts` (the channels, signing, the manifest, the
  release and npm), each tool described in `scripts/lib/standalone-tools.ts`
  with its repository (`outerTerminalsRepository`, `outerHoloRepository`,
  `outerCryoRepository`, `outerVisorRepository`), source folder, targets and
  Keychain item. A run
  builds the tool's binaries at `<version>-beta.<n>` (the next number after the
  newest tag in its repository) or `<version>` from its `package.json`,
  refusing a beta of a version already released as stable, signs the Mac
  binaries with the Developer ID identity, hardened runtime and
  `scripts/lib/bun-binary-entitlements.plist` and notarizes them, npm-packs the
  packages into `.cache/outer/<tool>-publications/<version>/`, pushes the
  standalone snapshot of the tool's folder to the repository's `beta`, and
  writes there `<tool>-<version>.json` signed with the Ed25519 key in the
  Keychain item `outermachines-<tool>-signing-key`, whose public half
  `packages/<tool>/release-signing-key.pem` must hold; the manifest names
  every tarball's, every packed file's and every release file's sha256, and
  whether it was made for the public repository and which. Then it makes a
  draft GitHub release on the snapshot with the manifest, its signature, the
  public key and the tool's release files (terminals adds its tarballs; holo,
  cryo and visor ship binaries on npm only), stages the platform packages
  and the main one last under the npm tag `beta` or `latest` with
  `npm stage publish`, which asks for no 2FA, waits up to an hour while you
  approve them together on npmjs.com (Staged Packages in your account
  settings, one 2FA challenge for the batch), publishes the
  release, which makes the tag `v<version>`, and for a stable points the main
  package's npm tag `beta` at it too, one more challenge (the main package
  pins its platform packages' versions, so nothing reads their tags), and
  fast-forwards `main`; staging needs npm 11.15.0 or later on Node 22.14.0 or
  later, which the prerequisites check; npm gives the
  first version it holds the tag `latest` whatever its tag, so until the first
  stable `latest` is the first beta. It checks every prerequisite, the
  snapshot repository's branches among them, then, before building, asks once
  whether to go on whenever the run sends anything out: the Mac binaries to
  Apple's notary service, the snapshot to a repository, the release or the
  packages (`-- --yes` answers yes). A publication that stopped after its
  manifest is finished with `-- beta --resume <version>`, which builds nothing,
  checks the kept manifest, its tarballs and release files, that it was
  signed with Developer ID, that its key is the pinned one, that it was made
  for the public repository (a `--to` manifest records that it was not) and
  that its name, version, channel, tag, npm tag and repository are this
  tool's, and does only what is not done yet. `-- --to <empty folder>` writes
  the publication into a folder and uploads nothing, the snapshot going to
  `<folder>/source.git` unless `-- --mirror <bare repository>` names another;
  without `-- --unsigned-test-build` such a run still signs with Developer ID
  and notarizes, so it asks first; `-- --unsigned-test-build --to <folder>`
  builds the working tree with a throwaway key and an ad-hoc signature and
  does not notarize; `-- --version` names the version. Every platform
  package holds `NOTICE` and `RUNTIME-LICENSES`: Bun's license
  (JavaScriptCore and WebKit are LGPL-2) and the license texts of each npm
  package the compile's metafile shows bundled into the binary, and its
  `license` is the SPDX AND of what it ships; the main package's `engines`
  is the highest `node` its dependencies ask for. visor's packages are
  `darwin-arm64`, `linux-arm64` and `linux-x64`; on top of the shared ones,
  its hooks in `scripts/lib/visor-packages.ts` build and add, in
  `share/visor`, what that platform runs: the image recipes, the guest agent,
  `visor-init` and visor's kernel built at its pin (Apple's on darwin,
  Firecracker's on Linux) with its config, `pins.json` and the kernel's
  license texts, the Apple helper (signed with the virtualization
  entitlement) and the Mac `visor-network` on darwin, the Firecracker broker
  and the Linux `visor-network` on Linux, the network card's `NOTICE` and
  licenses, and `THIRD-PARTY-LICENSES`, made from `go version -m` of each Go
  program and the Go module cache; its `visor` binary is also the Firecracker
  worker the broker starts (`visor firecracker-worker`); its main package
  holds the promise client built for Node with its types; and its release
  files are the kernel's source, the pinned kernel.org tarball and each
  kernel config, which each package's `NOTICE` names. visor builds only on a
  Mac
- The mirror rule: `--mirror` on any of these commands is for trial runs, so
  it takes only a local path or a `file://` URL to an existing bare
  repository, after any `insteadOf` or `pushInsteadOf`, and refuses every
  other destination before building
- `bun run mirror:preview` - Show what the next release's source snapshot
  publishes (`-- --list`), and with `-- --compare` whether the public `beta`
  already holds it; `-- --plugins` shows the plugin repository's snapshot and
  `-- --flauxde` flauxde's (`packages/flauxde`, less what its `.mirrorignore`
  names), which goes to OuterMachines/flauxde; flauxde's snapshot stands alone,
  its `package.json` with the catalog's versions and the root's typecheck tools
  and its `tsconfig.json` with Outer's base merged in.
  `-- --to <empty folder>` writes the snapshot into a folder, where
  `bun install` and `bun run typecheck` prove flauxde's snapshot builds on its own;
  `-- --terminals` shows the terminals repository's (`packages/terminals`,
  less what its `.mirrorignore` names), which stands alone the same way,
  `-- --holo` the holo repository's (`packages/holo`), `-- --cryo` cryo's
  (`packages/cryo`, going to OuterMachines/cryo), and `-- --visor` visor's
  (`packages/visor`), which goes to OuterMachines/visor and stands alone the
  same way
- `bun run visor:preflight` - Write visor's snapshot into an empty folder (a
  temporary one, or `-- --to <folder>`) from `HEAD`, `-- --ref <revision>` or
  `-- --working-tree`, then there `bun install` and visor's own
  `bun run preflight`: check its boundary, typecheck, build, and build the
  guest agent, network card, Firecracker broker and on a Mac the Apple helper;
  `-- --scenarios` then runs visor's scenarios against that build. Run it on a
  Mac and on a KVM Linux host before a publish: for a Linux host without this
  repository, `-- --to <folder> --snapshot-only` writes the snapshot alone;
  copy it there, run `bun install` and `bun run preflight` in it, install
  visor's broker from that build with `sudo visor host install --user <uid>`,
  then `bun run preflight -- --scenarios`
- `bun run publish:plugins` - Publish the plugins the product does not ship
  by default to the local release feed's `plugins/marketplace.json`, without
  the VM runtime packs
- `bun run release:server` - Serve the local release feed while it runs; dev
  builds on the Local update channel update from it and read its plugin
  marketplace; `-- --tailscale` also serves it on the Mac's Tailscale address

### Desktop (`products/desktop/`)

- `bun run dev:desktop` - Recommended desktop dev entrypoint with steadier logs
- `bun run --cwd products/desktop dev` - Start Electron app directly via
  electron-vite
- `bun run --filter=desktop build` - Build Electron main/preload/renderer bundles
- `bun run --filter=desktop package` - Package the Electron app locally with
  electron-builder
- `bun run --filter=desktop make` - Build desktop distributable artifacts with
  electron-builder
- `bun run --filter=desktop publish` - Build and publish desktop artifacts with
  electron-builder
- `bun run --filter=desktop lint` - Run Oxfmt and Oxlint checks

### Common package commands

- `bun run --filter @outer/product-outer dev` - Start the Outer product runtime
  directly
- `bun run --filter=@outer/web dev` - Start only the web Vite shell
- `bunx --bun turbo run typecheck --filter=@outer/client` - Typecheck the shared app
  package through Turbo's cache
- `bun run --filter=@outer/invocation-runtime build` - Build the sandbox-side
  runtime bundle
- `bun run --cwd products/outer scenarios -- --suite core` - Run the core
  end-to-end harness scenarios on Pi through the environment driver

Always run package-scoped typechecks through Turbo from the repository root:
`bunx --bun turbo run typecheck --filter=<workspace>`. Do not use
`bun run --filter <workspace> typecheck` or a package-local `bun run typecheck`
for routine verification because those commands bypass Turbo's typecheck cache.
Use Turbo's `--force` flag when an intentionally uncached typecheck is required.

## Architecture

- **Monorepo**: Bun workspaces are defined in the root `package.json`.
- **Product root**: User-visible behavior is modeled as `Task -> Attempt ->
  Journal`: a Task has Attempts and dependencies, its status is derived from
  its Journal entries, and Task-to-Task waits are dependencies. Tasks split
  into child Tasks; a root Task is only a Task with no parent.
- **Sessions/runs**: Sessions and runs are internal execution identity and trace
  projection beneath Task. Do not introduce new user-visible session navigation,
  session-keyed submit flows, or session-as-handoff behavior.
- **Gateway ABI**: `packages/gate/src/contracts/` defines schemas, service
  interfaces, socket frames, and projections shared across product boundaries.
- **Product composition**: `products/outer/` owns the concrete product identity,
  prepared-plugin roster, plugin package dependencies, and source/compiled
  product entrypoints.
- **Runtime implementation**: `packages/distro/src/` owns generic product
  behavior, Task scheduling, spaces, permissions, evidence, observer
  projections, and data-driven distribution mechanics. Core packages must not
  import, depend on, name, or branch on concrete capability plugins.
- **Invocation runtime**: `packages/invocation-runtime/` runs bounded work
  invocations inside isolated workspaces and emits framed output to the host.
- **UI projection**: `packages/client/` renders gateway contracts, runtime events,
  transcript/session-live projections, query results, and local view state. It
  does not own lifecycle, authority, or durable evidence.
- **Web shell**: `products/web/` is a Vite host that boots the shared renderer
  from `packages/client/`.
- **Desktop shell**: `products/desktop/` is an Electron host for the same
  renderer and packaged backend assets.
- **Path aliases**: `@/` maps to `./src/*` in web and desktop packages. Desktop
  uses `@main/*` for its main process. Shared packages use package import maps.
- **Styling**: StyleX and Astryx presentation primitives in `packages/ui-react`,
  with shared theme contracts in `packages/design-contract`.
- **Fonts**: Geist and Geist Mono.
- **Catalog**: Shared dependency versions are defined in `package.json` under
  `workspaces.catalog` and referenced as `"catalog:"`.

### Concepts

- **Task**: The object created from accepted intent. A Task owns
  dependencies, Attempts, artifacts, transcript evidence, links, and observer
  projections. A root Task is only a Task with no parent: it has no type, route
  family or id name of its own, and what sits once per tree is read and written
  on the task routes.
- **Attempt**: One bounded try by a processor, tool program or provider at a
  Task's goal. A retry is a new Attempt.
- **Journal**: The one recording system: every durable record is a Journal
  entry on a stream. Evidence stays the ordinary word for whatever supports a
  claim: transcripts, plan history, artifacts, and links.
- **Space**: Application/place boundary with local state, tools, triggers,
  workflows, policies, and exports.
- **Session/Run**: Internal execution machinery and trace projection under Task,
  not product identity.

### Product and Distro runtime

- `products/outer/` contains the concrete Outer distribution document and
  product entrypoint. Add or remove built-in capability plugins there, never in
  a core package.
- `packages/distro/` contains the generic active runtime, gateway/control plane,
  runtime services, Task implementation, spaces, evidence, observer
  projections, and strict product-distribution decoder used by web and desktop.
- When debugging runtime, auth, service projection, Task scheduling, or product
  behavior, start in `packages/distro/src/` and the relevant framework package.
  For concrete Outer roster or product-entrypoint issues, start in
  `products/outer/`.
- If a task involves capability-owned behavior, first determine whether it
  belongs in `packages/distro`, `packages/gate`, `packages/services`,
  `packages/spaces`, or `capabilities/plugins/*`.
- Treat `packages/distro/src/sessions/` as legacy/internal session/run/transcript
  machinery below Task. New product behavior should normally route through Task,
  evidence, and observer seams instead.

### Compiled Gateway desktop folder

- Packaged Desktop consumes one target from the compiled Gateway release root
  selected by `OUTER_GATEWAY_EXECUTABLE_RELEASE_ROOT`.
- Electron Builder stages that target under `Contents/Resources/gateway`.
  Desktop verifies its host-target manifest and every file's digest before the
  first launch of a build, and again whenever a file in it changes.
- `products/desktop/resources/backend/` and
  `products/desktop/resources/node/` are retired paths and must remain absent.
  Do not recreate, ignore, or add fallback readers for either path.

### Build outputs after source changes

- Before finishing any code change, audit the touched packages for build outputs
  and verify which artifact the runtime/test path actually loads. A `build`
  script or `dist/**` export is a signal to check, not automatic proof that the
  package must be rebuilt for the current task.
- Rebuild when the touched package is consumed through generated/default
  artifacts rather than source, or when the changed package emits an executable
  runtime bundle. Known packages that commonly need package-local builds after
  source changes include `packages/processor`, `packages/invocation-runtime`,
  `packages/invocation-runtime-protocol`, `packages/services`, `packages/spaces`,
  `packages/tools`, `packages/transcript`, `packages/gate`,
  `packages/gate-adapters`, `packages/plugin-ui`, `packages/authoring`,
  `packages/sdk`, and `packages/utils`.
- `packages/invocation-runtime` is a special runtime package: its build emits
  `dist/bundle.mjs`, which sandbox/runtime paths can execute directly, so rebuild
  it after invocation-runtime source changes.
- `packages/distro` usually does not need a package build for normal
  source-runtime debugging because its dev script runs `src/index.ts` with
  development conditions. Build it only when validating default/exported package
  artifacts, release/package behavior, or a downstream generated distribution
  that consumes `dist`.
- For Gateway API contract changes, run the relevant generation command
  first, such as `bun run generate:sdk`, then build the package whose generated
  output changed.
- For capability plugin changes under `capabilities/plugins/*`, do not assume
  source edits are live. Re-run plugin preparation from the repo root with
  `bun --conditions=development packages/authoring/scripts/prepare-plugin.ts capabilities/plugins/<plugin-name>`
  and inspect the artifact directory printed by that command. Prepared packages
  live under `.cache/outer/prepared-plugins/`; `dist/**`, `contributions.json`,
  and `integrity.json` belong there. Development web and desktop runners watch
  plugin inputs, prepare affected packages, and activate updates after Task is
  idle. Product and release consumers use the generated distribution under
  `.cache/outer/prepared-products/`. Plugin preparation resolves workspace
  development exports, including `capabilities/plugins/helpers`, from source.
  Rebuild a shared package separately only for consumers of its default artifacts.
- For desktop packaging/runtime distribution changes, build the required
  package/plugin outputs, produce the compiled Gateway release target, and
  package Desktop with `OUTER_GATEWAY_EXECUTABLE_RELEASE_ROOT` pointing at that
  release root. Desktop packaging must not fall back to workspace source, an
  embedded Node runtime, or a generated Distro mirror.

### Product store layout

- The product store's layout is the generated roster in
  `packages/distro/src/database/current-schema/`; the runtime installs and
  validates that roster, not the declarations. After changing a product-store
  Drizzle table or a trigger declared beside one, run
  `bun run --cwd packages/distro generate:current-schema-roster`.
- Once a release cut (`bun run release:cut`) has sealed the store, the same
  command makes the change's migration with drizzle-kit (answer its rename
  questions in a terminal) and adds the declared triggers a table rebuild
  drops. A data-moving step goes in that migration's `data.ts`, written in
  Drizzle and Effect against tables declared in that file as they are at its
  generation, and is listed in `data-steps.ts` with the Task JSON columns it
  rewrites. A sealed migration never changes.
- After a seal, a breaking change to a Task JSON column's schema needs such a
  data step: make its migration with `generate:current-schema-roster -- --data
  --name <name>` when the layout did not change. The store check fails the
  change without one.
- A Journal kind's value, a Journal entry's body, the fleet fact envelope and
  every fleet fact payload are held by the contract check: a Journal kind's
  shape after a seal, fleet facts and the signed bodies of Journal kinds
  against the peer wire baseline. A Journal kind's shape changes only with a
  new version and a rule from the previous one in
  `packages/distro/src/journal/journal-rules.ts`, message
  `journal:<kind>.v<N>`, direction `request`, never a retire rule; stored
  entries are upgraded on read and never rewritten. A Journal kind version no
  release has sealed is held the same way once `bun run contract:step` records
  it in `packages/gate/src/contracts/journal-contracts.json`, since any build
  from main may already write it to a paired computer; only a version that
  never left its branch is recorded again, with `bun run --cwd packages/distro
  step:contract-revision -- --rerecord journal:<kind>.v<N>`. A query or
  trigger that names a kind's versions reads them through
  `journalReadableRecordSchemaVersions`, and the version it passes moves with
  the kind's. A fleet fact payload or the envelope has no rule path: a change
  an older computer could not read, a new record family or version among
  them, passes only in a commit that moves `PEER_PROTOCOL_OLDEST`, and the
  check refuses a fact family or version main's peer wire baseline does not
  hold at the same oldest, since an older computer holds that fact and every
  later one of its stream (other streams go on, and it logs the family once);
  the same holds inside a signed body of a Journal
  kind's value.

### Networking and wire compatibility

- Each owner has one lead. It orders records and guarded object writes in a
  feed. Followers resume from a revision and chain, or catch up from a
  snapshot. Check the term and the expected object version on a guarded
  write. Preserve records made while away until the lead accepts them or
  sets them aside. A connection alone does not prove a copy has caught up.
- Keep lead selection, Task ownership and execution location separate.
  The Task holder claims work through the lead, carries the state needed
  to resume and can release a quiet Task. A place supplies an execution
  environment. Route services between members through lead channels.
  Check membership and owner scope on each request, including content
  reads. Preserve historical signatures when membership changes.
- Start with `packages/distro/src/lead/` and the paired computer journeys
  in `docs/verification/features/`. Use fresh disposable roots to exercise
  pairing. Keep existing stores safe. A fresh pair gives no evidence for
  upgrading a pre-lead store. Sharing a Space across people's own Gateways
  and running a lightweight hosted lead are follow-ups. An ordinary hosted
  computer runs a full Gateway.
- Keep the lead, remaining peer, app, Journal and store compatibility checks
  separate. Run `bun run check:generated-artifacts` after changing a boundary.
  It includes `check:lead-boundary` and both wire checks. Regenerate affected
  contracts and exercise both ends of a change with the actual builds.
- Every message still exchanged under the peer
  protocol is in `PEER_WIRE_SCHEMAS` and is decoded on arrival through
  `decodePeerMessage` in `packages/gate/src/contracts/peer-wire.ts`, or
  exactly where it is kept as it arrives. A message kept as it arrives
  (`peerWireKeptExact`: one signed at its root, a fleet fact envelope, a
  tree's edits, `journal-command.outcome`, the compact computer proof token,
  and the payload, answer, authority and result of every Journal command kind
  the relay carries, which `JOURNAL_COMMAND_KIND_SCHEMAS` lists; a new kind
  goes there with its schemas) is decoded exactly. Every other message is
  exchanged only. Inside it, a body marked `SIGNED_CONTRACT_BODY` or
  `KEPT_EXACT_CONTRACT_BODY` is decoded exactly too: mark kept-exact any value
  the receiver stores, hashes or passes on, such as a frontier, a content
  object, a trust fact, a carried Task copy, a place's copy or capture, a
  create call or a Task declaration. A mark on one member of a union holds
  the whole union exact, since a pointer names a path and not a member, so a
  member that must be exact among tolerant ones gets a wire message of its
  own: a change to or hold on a place's copy is `place-copy.request`, whose
  action is decoded exactly while its envelope stays tolerant, and every other
  place action, `call` among them, is `place.request` and tolerant. A field a place call may gain is free only if
  an older host that ignores it still runs the operation meant. Put a mark before a schema's checks: the contract
  cannot see a mark put after one, and the check reports it, for a message
  kept at its root too. A field this computer does not know inside an exact
  body of a request (a name ending in `.request`, such as a create call, a
  Task declaration or place copy change) or inside a Journal command payload
  can be refused with status 422 and `fields_not_understood`. Name the
  computer to update. An older computer can refuse a request with a new
  optional field in such a body while exchanging everything else. Removing
  that field, changing a signed body or adding a field in an exact answer
  still needs a protocol change. Outside exact bodies, unknown fields can be
  dropped. Check that ignoring them preserves the operation's meaning.
  Register new call kinds in `PEER_CALL_KINDS` and handle authenticated
  404 `call_not_found` separately from an unreachable computer.
  Preserve `TOLERANT_PEER_PROTOCOL` at its introduction. To stop speaking
  older versions, set both protocol bounds to the new number as literals.
  A new required field, a new answer to an existing call or a change that
  lets a sender produce a value the receiver rejects needs a protocol move.
  Reordering fields, `required`, literals or a peer union's members reports no
  break (an app union's members are compared as written, as on main), though
  the file's digests change, so it still needs a record.
  The check cannot see a custom filter, a transformation's getter, a record
  key's constraint, `uniqueItems`, or a pattern from a regular expression
  without the `u` flag, which Effect 4.1 does not render (a change to such a
  pattern reports nothing, and a rule's value is not checked against it); for a
  fleet fact it reports those only as "contract changed", which a move covers.
  It also forgives an answer variant whose literal equals a request kind added
  in the same change, though an existing call could answer with it, so give a
  new answer to an existing call a literal no request kind uses. The check
  cannot infer when ignoring an optional field changes an operation. Use an
  exact request body or a new call kind when the receiver must understand
  it. For eligible requests, use a must-understand entry instead.
  An entry in
  `PEER_MUST_UNDERSTAND` at a new `PEER_PROTOCOL_VERSION` names the field of a
  request `askComputer` sends (`PEER_ASKED_REPLIES` lists them) and says what an
  older computer gets instead: `withheld: "field"` when the field's absence is
  safe, so it is taken out and the message goes, or `"unit"` when the unit
  holding it must not go without it, so a computer whose agreed protocol with
  the receiver is below the entry does not send it and says why. A caller of
  `askComputer` handles the failure marked `notUnderstood` and tells the person
  what did not go and why, naming the computer to update.
  Never strip fields from signed data. Withhold the whole unit when needed.
  Do not gate a field that older senders already send, or a message kept whole.
  A change an older computer could not read moves `PEER_PROTOCOL_VERSION` alone, set as a
  literal above `PEER_PROTOCOL_OLDEST`, which stays, when a rule in
  `PEER_CONTRACT_RULES` at that number translates it: the newer computer
  translates what it sends down to the protocol both speak and what it receives
  up from it, so older computers keep exchanging. A rule's pointer names a field
  in the older shape and never the root: a rename moves it to `to`, an addition
  fills a field the newer shape requires and older builds lack, a removal drops
  one the newer shape lacks and restores it going down, a default fills a field
  both shapes have when it is absent, only on the way to the side (`requiredBy:
  "newer"` or `"older"`) that requires it, with a value that side's shape takes,
  a literals rule maps literals one to one and never maps a literal the newer
  shape still has, and a transform rewrites the value at its pointer both ways
  when it is present, never when it is absent. Add, remove and default edit each
  union member that holds the field, so a literals rule may rename a union's
  discriminator, and a rule is fitted to the shape of the newest landing that
  spoke its own number, so a later rule never changes one that shipped. The
  check judges a rule by doing what it does: it translates every older landing's
  shape up and this build's down with the rules and compares what each side
  would receive as it compares any change, catch-all included, so a rule that
  translates nothing, hides a reshaped subtree or drops a field either build
  reads fails, and so does a change beside it that no rule handles. It also
  fails a rule whose value the receiving shape refuses (its type, literals,
  length, pattern, range and count, and this build's own decoder where it has
  the pointer), an addition or removal that only changes whether a field is
  required (that is a default), a rename or transform at a pointer several
  members of a union hold, a rule that touches a signed or kept-exact body,
  retires a message or names one `PEER_SENT_UNTRANSLATED` lists, rules on one
  message that do not compile together, and a rule or entry outside the build's
  range; both are removed once the oldest passes them. A transform's functions
  are not checked: the check takes them to turn a present value into the other
  side's shape and keeps the field's own requiredness, so drive one between the
  two builds. Reverting a ruled change takes a new number and a rule back, never
  the old number again. A peer request takes its number only from
  `atAgreedPeerProtocol`. Build the request at the agreed version inside
  the callback. A 426 naming a shared version causes one retry rebuilt at
  that version. Use `peerHeard` when reachability since startup matters.
  Remove gates at or below the oldest supported version.
  The peer wire messages, fleet fact payloads and Journal kinds' signed bodies
  are checked against `packages/gate/src/contracts/peer-baseline.json`, recorded
  at `PEER_PROTOCOL_OLDEST` apart from the app contract's seal. It holds every
  form of each message that has landed on main at that number, by content digest
  and with the landing it arrived at, and never drops one; the check compares
  the tree with the forms current at each landing, so a change is checked
  against every build that landed at this number, a field added at this number
  and reshaped later among them. Each landing also records the
  `PEER_PROTOCOL_VERSION` it spoke, and a rule or must-understand entry covers a
  change only against landings that spoke below its number, so a number a landed
  build already speaks is never reused for a change, and the newest never moves
  back. The file is made, never edited: `bun run contract:peer-baseline` reads,
  through git, the file of the commit this tree sits on: `HEAD` for a tree with
  changes, `HEAD^` for a clean checkout of a commit, or the full sha
  `OUTER_PEER_BASELINE_BASE_REF` names, and a value there that is not a commit
  in the clone fails the check. It keeps every form that file records and adds
  this tree's changed forms as one new landing, or an empty one when only
  `PEER_PROTOCOL_VERSION` moved, so every commit's file is made from its own
  first parent's: a lane with several commits records each on its parent (after
  a rebase, again for each commit in order), and on main CI checks every
  first-parent commit a push adds against its parent, other than one that
  changes only documents and workflows. When the oldest moved it keeps the
  landings that spoke at or above the new oldest, renumbered from 0, since
  builds on main still speak them; when none remain, or the parent holds no
  file, it starts afresh at landing 0. Every commit that changes a peer shape,
  even freely, runs it, and the check fails while the committed file is not
  exactly what it makes. So a form a branch tried and dropped before its commits
  land never lands, a form any landed commit carried does, and a merge conflict
  in the file is resolved by running it again on the rebased tree. A fleet fact
  payload change the build itself could no longer read from its own store fails
  against the sealed baseline whatever the oldest, for the changes the check
  names.
- The lead's wire, listed in `packages/gate/src/contracts/lead-wire.ts` (each
  verb's request and answer, the connection's socket frames, the channel
  invite and peer hello, and the constants both ends agree on), is held by
  `check:lead-contract` against `packages/gate/src/contracts/lead-baseline.json`,
  made only by `bun run contract:lead-baseline` from the parent commit's file
  with this tree's changed forms as a new landing, as the peer baseline is,
  and afresh from this tree alone at a merge commit or while a merge is in
  progress, since other stages still change these shapes until it lands. An
  optional field added or removed outside a signed body (`LEAD_SIGNED_BODIES`)
  is free. Any other change to a verb needs a rule in `LEAD_CONNECTION_RULES`
  at a `LEAD_PROTOCOL` above every landing that spoke the old form, which the
  check judges by translating each side to the other; a change to a frame, a
  channel message or a constant, or one no rule translates, needs
  `LEAD_PROTOCOL_OLDEST` moved past those landings.

## Tooling

- **Oxfmt** for formatting and **Oxlint** with oxlint-tsgolint for linting;
  configs are `.oxfmtrc.json` and `.oxlintrc.json`, with 2-space indentation
- **React Compiler** is enabled through the Vite configs in
  `products/web/vite.config.ts` and `products/desktop/electron.vite.config.ts`
- **`effect-tsgo tsrs`**, from `@effect/tsgo`, is the package typechecker and
  the package compiler: tsrs, the Rust port of TypeScript 7, with Effect's
  diagnostics built in. Every `typecheck` script runs
  `effect-tsgo tsrs --noEmit` and every package `build` emits with
  `effect-tsgo tsrs`. It works by TypeScript 7.1's rules, so a tsconfig names
  its ambient `types` and sets `strict` when it does not extend
  `tsconfig.base.json`. Plain `tsrs` and tsgo are not installed: do not run
  them, with `bunx` either, or add them back. `@effect/tsgo` has no Linux
  musl build. TypeScript remains in the dependency graph for ecosystem
  compatibility. Strict options live in the shared `tsconfig.base.json`,
  targeting ES2023.
- Effect's rules are set in `tsconfig.base.json` under the
  `@effect/language-service` plugin, and a finding fails a typecheck or a
  build like a type error. A rule set to `off` there still has findings in
  this code: turn one on only in the change that clears them, and never turn
  one off to land a change.
- Type checks never generate declarations; package builds do by passing
  `--declaration` to `effect-tsgo tsrs`. Do not put `"declaration"` back into
  a tsconfig used for type checking.

### Lint and typecheck what you changed

- Before landing a change, lint only the files it changes: `bunx oxfmt --check
  <files>`, `bunx oxlint --deny-warnings <files>` and
  `bun run lint:anti-slop -- <files>`, together with
  `bun run check:generated-artifacts`.
- Typecheck only the workspaces it changes:
  `bunx --bun turbo run typecheck --filter=<workspace>` for each. When it
  changes a package's exported types, use `--filter=...<workspace>` so the
  workspaces that depend on it are checked too.
- Run `bun run knip`, the unused-code check, before landing. It reads the
  whole repository in about 6 seconds and fails on a file nothing imports, an
  export or type nothing outside its file uses, a dependency nothing uses, or
  an exception in `knip.config.ts` that is no longer needed. Remove what it
  names. An exception is an exact file or name in `knip.config.ts` beside the
  others of its kind, for a use the check cannot see, such as a name read from
  source text or a file a script launches by path. A build that edits files
  listed under `filesHeldByOtherBuilds` removes their entries when it lands
  and clears what the check then reports.
- Do not run the whole-repository `bun run lint` or `bun run typecheck` to
  land a change.
- A warning fails like an error. Fix what the rule names; an inline disable,
  an ignore or a rule change is not a fix.
- A lint that does not finish within a few minutes is a fault, not load. A
  literal U+FFFD in a `u`-flag regex made tsgolint 0.21.0 spin forever
  (2026-10-17). Find such a cause by linting one file or folder at a time. A
  cutoff must kill tsgolint's whole process group, or tsgolint is left
  spinning.

### Required anti-slop gate

- Anti-slop is mandatory for all authored files supported by Oxlint. The full
  sixteen-rule suite runs through normal `bun run lint`. Packages do not opt in,
  and violations fail the check.
- Before finishing a code change, run `bun run lint:anti-slop -- <paths>` on
  every changed supported file, checking the whole file, including existing
  findings.
- Do not bypass failures with inline disables, downgraded rules, new broad
  exclusions, or an allowlist of promoted packages. Legitimate exceptions must
  use tested rule semantics or exact ownership declarations in both configs.

### End-to-end scenario authoring

- Build acceptance journeys from small, named, independently selectable
  scenario functions or test cases. Canonical execution composes those exact
  units; an environment selector or stop-after checkpoint inside one giant test
  is not a scenario boundary.
- Give every scenario explicit assertions, ordered checkpoints, prerequisite and
  artifact identities, isolation, budget lane, and named waits with bounded
  deadlines. Emit `scenario_started`, `checkpoint_reached`,
  `checkpoint_failed`, and `scenario_completed`; fail at the first unmet
  checkpoint and retain the bounded report/root.
- Keep `L1` normally within 30 seconds and never call it focused above 60
  seconds. Longer journeys must retain small public-boundary `L1` scenarios
  for changed behavior. Do not hide multiple tracker scenarios behind one
  terminal result.
- Harness proofs drive the real harness against the scripted model server
  (`packages/flauxde`), pointed at it the way production points
  the harness at the egress broker. Never hand-fake a model wire format in a
  test.
- A committed scenario asserts what a person could see. A measured number,
  such as a statement count or a time, is reported and not asserted, except
  in a budget guard.

## Preferences

- Do not use relative imports.
- Do not add code comments, including line comments, block comments, doc
  comments, or commented-out code. Express intent through naming, types, and
  structure instead.
- Always use Effect for schemas, validation, error handling, filesystem access,
  path handling, Vitest tests, and structured runtime workflows when adding or
  changing TypeScript logic.
- Always use Drizzle for database schema, query, and persistence work. Do not
  bypass Drizzle with ad hoc SQL unless the task explicitly requires it and the
  reason is documented.

## Tool calling

- Always use parallel tools when applicable.

<!-- BEGIN:turborepo-agent-rules -->

# This is NOT the Turborepo you know

Turborepo configuration, task behavior, and CLI commands can vary between installed versions and may differ from your training data. Resolve the `turbo` package from this file's directory or relevant workspace; in monorepos, it may not be visible from the repository root. For example, run `node -p "require.resolve('turbo/package.json')"` from a workspace that depends on `turbo`.

Read `docs/README.md` inside that installed package first, then read the relevant pages from its `docs/` directory before changing Turborepo configuration or commands. Heed deprecation notices. These bundled docs match the installed package version and are available without network access.

This block is written and re-added by `turbo` before repository-scoped commands when an AI agent is detected. In the Turborepo source repository, its template is defined in `crates/turborepo-cli/src/cli/agent_guidance.rs`. Removing the managed block while updates are enabled means a later qualifying invocation will add it again. Set `"agentGuidance": false` in the root `turbo.json` or `turbo.jsonc` to opt out; this does not remove an existing block. Keep the block committed with your work to avoid an uncommitted change on the next agent invocation.
<!-- END:turborepo-agent-rules -->
