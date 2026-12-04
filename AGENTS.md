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
  `packages/scripted-model-server`. Controlled external services may make a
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

- `bun run dev:web` - Start the host runtime plus Vite web shell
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
- `bun run mirror:preview` - Show what the next release's source snapshot
  publishes (`-- --list`), and with `-- --compare` whether the public `beta`
  already holds it; `-- --plugins` shows the plugin repository's snapshot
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
  kind's value. Every message paired computers exchange under the peer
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
  declared root, a harness offer, a place's copy change, a pointer, a folder upload
  step or a lead grant) or inside a Journal command's payload, and not inside
  a signed body, is refused by name: status 422, code
  `fields_not_understood`, naming where, and nothing of that call is stored
  or done (trust facts a Journal command's relay exchanged first stay, as on
  any delivery). The
  caller says "Update Outer on <computer>: it cannot take <what> yet", never
  "could not be reached"; a seat whose harness offer is refused so is still
  handed over, as to a successor that does not know the hand-over step,
  without its harness session, its copies or its place checkouts, so a Task
  goes on running when this computer goes away, and the hand-over report and
  log say what did not go and that its edits stay in its copy on this
  computer; a request to run a Task
  there ends refused with that sentence,
  and a relayed Journal
  command waits in the outbox with that reason, as one answered
  `call_not_found` does. So an optional field added to such a body, such as a
  new `create_task` argument in `TaskCreateSchema` or a field of the
  `task.delegate` or `task.ask` payload, which carry `TaskCreateTreesSchema`,
  needs no protocol move: an older computer refuses that one call by name and
  exchanges everything else. Removing an optional field there, and any other
  change inside a signed or kept-exact body, an answer's or a result's among
  them, still needs the move. Outside
  exact bodies a computer drops a field it does not know, at most 256
  occurrences of them (a message with more is refused; a refusal by name
  names at most 16 distinct fields, array positions read as `*`, however
  often they occur),
  unless the value could still be a member of an enclosing union that
  declares the field, and then decodes the rest exactly; a union split by a
  literal such as `kind` is first narrowed to the member that literal names.
  It skips a feed socket frame of a kind it does not know once the other
  computer has proved itself; the check cannot see when a frame is sent, so a
  new kind must not be sent before that. It answers a call it has no handler
  for, whether a path, a feed socket call, a Journal command kind or a kind
  `PEER_CALL_KINDS` names, with `call_not_found` and status 404 once the
  caller has proved itself and speaks a protocol it shares. The caller reads
  that as "this computer does not know the call", never as unreached: a feed
  socket call answered so is sent again over HTTP, a Journal command the relay
  carries waits with no timer (a person's command or a delegation shows its
  reason among the Task's waiting reasons; a member's turn shows only as
  still sending), and is sent again when a paired computer comes back (a restart
  of its Gateway counts), when this computer recognises its addresses again or
  when a Task's seat moves, and every other caller of a new kind of call needs
  its own way on. A computer that carries an answer, a task command or a
  member's turn for another computer, or a Space owner's member refusal,
  passes on what it received as it arrived. Every computer is tolerant from
  `TOLERANT_PEER_PROTOCOL`, 85, which stays where it is; a move of the
  oldest sets `PEER_PROTOCOL_OLDEST` and `PEER_PROTOCOL_VERSION` to the new
  number as literals instead of that alias. The contract check
  passes, with no protocol move, a change to an exchanged-only message that
  an older computer can ignore: a new or removed optional field outside a
  signed or kept-exact body, a new kind of call `PEER_CALL_KINDS` declares
  together with the variant of its answer of the same kind, or a new kind of
  feed socket frame or feed socket call path. A change an older computer could
  not read still needs the move: a new or removed required field, a literal it
  does not know, a loosened constraint (one only decoding applies, such as a
  trim, counts), a new answer to a call it already makes, a field one member
  of a union with no literal to split it by gains that another member
  declares, or a change inside a signed or kept-exact body other than the
  optional field above; any other change the contract shows is reported too.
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
  cannot see the hazard of what an older computer ignores: it drops an optional
  field and still answers success, and it never acknowledges a frame it skips,
  so a field or frame whose loss changes what the receiver does, such as one
  that narrows a copy, a seat carry or a setup change, is free only if a
  receiver that ignores it still does the right thing. Otherwise put it inside
  an exact body of a request, where an older computer refuses it by name, send
  it as a new kind of call, or mark it must-understand: an entry in
  `PEER_MUST_UNDERSTAND` at a new `PEER_PROTOCOL_VERSION` names the field of a
  request `askComputer` sends (`PEER_ASKED_REPLIES` lists them) and says what an
  older computer gets instead: `withheld: "field"` when the field's absence is
  safe, so it is taken out and the message goes, or `"unit"` when the unit
  holding it must not go without it, so a computer whose agreed protocol with
  the receiver is below the entry does not send it and says why. A caller of
  `askComputer` handles the failure marked `notUnderstood` and tells the person
  what did not go and why, naming the computer to update; a seat carry keeps on
  this computer only the copies, the session or the place checkouts such an
  entry names, and the place checkouts too when a copy stays, since a place
  checked out on the other computer would be given the folder without its edits,
  hands the rest over with the seat, and the hand-over report says what stayed
  and where its edits are, naming each folder; a `unit` entry anywhere else in
  the carry's offer keeps the whole carry here, and the seat goes without it.
  The offer names the folders whose copies stay (`heldBack`), and is sent even
  when nothing else goes; the computer taking the seat keeps that, or the
  folders of a carry it refused by name, beside the Task's harness files, and
  the Task's next turn there is told in one line which copies stayed on the
  other computer. The computer records every copy that stays when a seat goes,
  for whatever reason, a failed carry included, and when the seat comes back and
  the Task's next harness session opens here, it merges the copy the Task brings
  back into the one it kept. A path counts as changed there only when the
  version brought back differs both from the version the kept copy started from
  and from the Space folder now; a path only one side changed takes that side,
  and a path both changed, a folder against a file included, takes the version
  brought back and keeps this computer's beside it as `<path>.kept-<computer>`,
  numbered when that name is taken. The Task is told in one line. Before the
  first `unit` entry at `/action/offer/copies/*`, close one gap: a held copy
  whose Task is cancelled or settled on the other computer stays on disk,
  unmerged and unannounced. Such an entry may name a field inside a kept-exact
  body of that request, and inside a signed body only as a `unit`, since taking
  a field out breaks the signature; never one builds below its
  number already send, and never a message kept whole as it arrives. A change an
  older computer could not read moves `PEER_PROTOCOL_VERSION` alone, set as a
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
  the old number again. Two computers on the feed socket translate at the
  protocol the dialer asked in its upgrade, for the whole socket, the hello
  states the answering computer's range, and the dialer opens the socket again
  when it learns a newer protocol both speak and no call is open on it; every
  answer to a peer request states the answerer's range. A computer it has not
  heard from is unknown, not the oldest: it asks at its own newest, an older
  computer answers 426 with its number, and the request goes once more at that
  number. A peer request takes its number only from `atAgreedPeerProtocol`,
  which builds it at the agreed number and, after a 426 that teaches a number
  both speak, builds and sends it once more there, so no caller can forget the
  second ask. Only the feed socket, the computer service and place port streams
  and the seat carry's choice of what to hold back read the number with
  `peerProtocolInUse`: the feed socket and the service stream learn a refused
  upgrade's number by asking over HTTP and open again at it, the place port
  stream opens only to a computer heard since this one started, as on main, and
  the carry runs only for a heard successor. A command the outbox holds for an
  update waits only while the two computers share no protocol. Otherwise move
  the oldest. Two computers exchange at the newest protocol both speak, from
  `PEER_PROTOCOL_OLDEST` to `PEER_PROTOCOL_VERSION`, so a build keeps the
  recorded one in its range only while it still speaks that one's messages, and
  a gate at or below `PEER_PROTOCOL_OLDEST` is removed with its older branch.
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
  names. What turns on whether a paired computer has been heard since this
  computer started, such as a seat's lease grace or whether to ask that computer
  now, reads `peerHeard`, never a protocol number.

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
  (`packages/scripted-model-server`), pointed at it the way production points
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
