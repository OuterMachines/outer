# Working on Outer

Use **Bun** from the repository root for workspace scripts, executables and
Vitest. Keep development, builds and tests independent of a separate Node
installation. Run independent tool calls in parallel.

See [CONTRIBUTING.md](CONTRIBUTING.md) for setup, common commands and the
repository map. Read the relevant guide before starting specialized work.

- **Backend verification** — Follow the [verification skill](docs/verification/SKILL.md)
  and [feature map](docs/verification/features/README.md) to protect the
  owner's computer and prove the change before reporting it done.
- **Store, Journal, fleet, pairing or wire changes** — Follow the
  [compatibility guide](packages/distro/compatibility.md) for migrations,
  version rules and generated baselines. Never edit sealed migrations or
  generated baselines by hand.
- **Releases and release notes** — Follow the [release guide](scripts/releases.md)
  for local builds, publication, promotion and recovery. When asked for release
  notes, use `bun run release:notes`, group the highlights by what people use
  and commit `release-notes.md`.

## Code conventions

- No relative imports or code comments, including doc comments and disabled
  code. Use package import maps, `@/` in web and desktop, and `@main/*` for
  Electron main. Keep shared versions in `workspaces.catalog` and reference
  them with `"catalog:"`.
- Use Effect for schemas, validation, errors, filesystem and path operations,
  Vitest tests and structured runtime workflows in TypeScript.
- Use Drizzle for database schemas, queries and persistence. Only use ad hoc
  SQL when the task explicitly requires it and document why.
- Use Oxfmt and Oxlint with two-space indentation. Use `@effect/tsgo` for
  typechecking (`effect-tsgo tsrs --noEmit`) and compilation. It has no
  Linux musl build. Never install or run standalone `tsrs` or
  `tsgo`. Specify ambient `types` and enable `strict` if a config doesn't extend
  `tsconfig.base.json`. Pass `--declaration` only at build time.
- Effect diagnostics in `tsconfig.base.json` under `@effect/language-service`
  fail builds and typechecks. Never disable a rule to land a change.
  Enable a rule only with the fixes for its findings.

## Ownership

- **Tasks** own attempts, dependencies, artifacts, links and evidence.
  An Attempt is one bounded try. A retry starts a new Attempt.
  Record durable state in Journal streams and derive Task status from
  entries. Model waits as Task dependencies. A root
  Task is just a Task without a parent. Use the same IDs and Task routes for
  tree-wide data. Keep sessions and runs internal to execution and tracing.
  Never key navigation, submission or handoff by session.
- **Runtime** — Start in `packages/distro/src/` for scheduling, permissions,
  persistence, Spaces, the Gateway and observer projections. A Space owns its
  state, tools, triggers, workflows, policies and exports. Shared contracts
  live in `packages/gate/src/contracts/`, `packages/services/` and
  `packages/spaces/`. `packages/invocation-runtime/` executes sandboxed work.
- **Product and plugins** — `products/outer/` owns the entrypoints, identity,
  plugin dependencies and roster. Keep capability implementations in
  `capabilities/plugins/*`. Core packages must never import, depend on, name
  or branch on concrete plugins. Keep standalone `flauxde` and `cryo` free
  of Outer imports.
- **UI** — `products/web/` and `products/desktop/` host `packages/client/`.
  Render projections and local view state there. Keep lifecycle, authority
  and durable evidence in the runtime. Use StyleX and Astryx in
  `packages/ui-react/`, themes from `packages/design-contract/`, Geist and
  Geist Mono.

## Run and rebuild

- Prefer `bun run --cwd products/web dev:client-fixture` for UI demos,
  recordings and interaction checks without a Gateway. Use `bun run dev:web`
  or `bun run dev:desktop` for the full app. The first launch can be slow.
  Run just the product with `bun run --filter @outer/product-outer dev`
  or just the web shell with `bun run --filter=@outer/web dev`.
- Check what each changed package's consumers actually load. Rebuild generated
  or default artifacts they use and any changed executable bundles. Distro dev
  runs from source. Rebuild Distro for consumers of its built output.
- **Invocation runtime** — Always run
  `bun run --filter=@outer/invocation-runtime build` after source changes.
  Sandboxes can execute `dist/bundle.mjs` directly.
- **Gateway API** — Run `bun run generate:sdk` first to regenerate OpenAPI,
  the SDK transport, API inventory and reference. Build packages whose
  generated output changed.
- **Plugins** — Run
  `bun --conditions=development packages/authoring/scripts/prepare-plugin.ts capabilities/plugins/<plugin-name>`.
  Inspect `dist/`, `contributions.json` and `integrity.json` in the printed
  directory under `.cache/outer/prepared-plugins/`. Preparation uses workspace
  development exports from source. Dev runners activate updates when idle.
  Product and release builds use `.cache/outer/prepared-products/`.
- **Desktop packaging** — Build required package and plugin outputs and the
  compiled Gateway target. Set `OUTER_GATEWAY_EXECUTABLE_RELEASE_ROOT` to its
  release root and run `bun run --filter=desktop package`. Stage the host
  target under `Contents/Resources/gateway` and preserve manifest and digest
  checks on first launch and file changes. Never fall back to source, embedded
  Node or a Distro mirror. Keep `products/desktop/resources/backend/` and
  `products/desktop/resources/node/` absent, with no ignores or fallback readers.

## End-to-end tests only

Drive the real app through the environment driver, CLI, HTTP or socket API,
official SDK or UI. Use the actual runtime, persistence, plugins, permissions
and sandbox. No unit, component, isolated service, mocked integration or
source-text tests. Do not restore deleted suites under another name.

- Backend scenarios use the same public `packages/environment-driver`
  operations as interactive investigations. Never expose private services
  for tests. Controlled external services are fine. Point the real harness at
  `packages/flauxde` as production points it at the egress broker. Never fake
  the model wire format.
- After setup in the verification skill, run the core suite with
  `bun run --cwd products/outer scenarios -- --suite core --no-build --max-load 1000`.
- Assert observable results independently through public Task state, persisted
  artifacts, files, processes or rendered UI. Model claims and mock call counts
  prove nothing. Report measurements. Assert them only in budget guards.
- **Commit a scenario only** for a mapped feature missing its acceptance
  journey, a regression that reached main or a person, or a budget guard named
  on the map. Keep other verifications outside the repo, run them on base and
  head, and retain them with the task report.
- Keep reusable scenarios and runners with their product or plugin. Only add
  a runner command and CI job for a qualifying scenario. Never add empty
  commands or report an absent suite as passing.
- Use `@effect/vitest` through Bun for new TypeScript tests, including scripts.
  Prefer the owning package's declared `bun run test` or its Vitest config
  with `bun x --bun vitest run ...`. Never use `node --test`. Only use
  `bun test` for an explicit native runner with `bun:test` imports.

### Scenario design

Compose the canonical journey from the same named, independently selectable
cases. Give each explicit assertions, ordered checkpoints, prerequisites,
artifact identities, isolation, a budget lane and named waits with deadlines.
Keep L1 normally within 30 seconds. Above 60 seconds it no longer counts as
focused. Retain small L1 cases for longer journeys.

Emit `scenario_started`, `checkpoint_reached`, `checkpoint_failed` and
`scenario_completed`. Fail at the first unmet checkpoint, retain the bounded
report and root, and report each tracked scenario separately.

## Before landing

1. Check the changed files with `bunx oxfmt --check <files>`,
   `bunx oxlint --deny-warnings <files>` and
   `bun run lint:anti-slop -- <files>`. Check every supported file in full,
   including existing findings. Treat warnings as errors. No inline disables,
   broad exclusions or weakened rules. Anti-slop exceptions need tested rule
   semantics or exact ownership declarations in both configs.
2. Typecheck changed workspaces from the root with
   `bunx --bun turbo run typecheck --filter=<workspace>`. For exported type
   changes use `--filter=...<workspace>` to include dependents. Use `--force`
   for an intentionally uncached run. Never bypass Turbo with package-local
   typechecks or run repository-wide lint or typecheck to land a change.
3. Run `bun run check:generated-artifacts` and `bun run knip`. Remove unused
   code and stale exceptions. In `knip.config.ts`, only add exact names or
   files for uses Knip cannot see. When landing changes to files in
   `filesHeldByOtherBuilds`,
   remove their entries and resolve the findings.
4. Complete the applicable builds and end-to-end verification above. For a
   compatibility change, regenerate affected contracts and exercise both
   ends with the actual builds.

If lint hangs for several minutes, isolate the file or folder. Stop the whole
tsgolint process group on timeout. A literal U+FFFD in a `u`-flag regex has
caused this before.

<!-- BEGIN:turborepo-agent-rules -->

# This is NOT the Turborepo you know

Turborepo configuration, task behavior, and CLI commands can vary between installed versions and may differ from your training data. Resolve the `turbo` package from this file's directory or relevant workspace; in monorepos, it may not be visible from the repository root. For example, run `node -p "require.resolve('turbo/package.json')"` from a workspace that depends on `turbo`.

Read `docs/README.md` inside that installed package first, then read the relevant pages from its `docs/` directory before changing Turborepo configuration or commands. Heed deprecation notices. These bundled docs match the installed package version and are available without network access.

This block is written and re-added by `turbo` before repository-scoped commands when an AI agent is detected. In the Turborepo source repository, its template is defined in `crates/turborepo-cli/src/cli/agent_guidance.rs`. Removing the managed block while updates are enabled means a later qualifying invocation will add it again. Set `"agentGuidance": false` in the root `turbo.json` or `turbo.jsonc` to opt out; this does not remove an existing block. Keep the block committed with your work to avoid an uncommitted change on the next agent invocation.
<!-- END:turborepo-agent-rules -->
