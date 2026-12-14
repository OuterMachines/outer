# Outer releases

Run these commands from the repository root. App releases run on a Mac.
CI does not publish. See [public source mirrors](public-mirror.md) for
snapshot contents and branch rules.

For a trial app or standalone tool publication, pass
`--unsigned-test-build --to <empty folder>` to `release:publish` or
`release:publish:<tool>`. This builds the working tree with throwaway keys
and skips notarization. **Using `--to` alone can still send binaries to
Apple.** Wherever supported, `--mirror` accepts only an existing local bare
repository by path or `file://` URL after Git rewrites (`insteadOf` and
`pushInsteadOf`).

## Local feed

| Command | Result |
| --- | --- |
| `bun run release:local:plugins` | Build the marketplace and, on Mac, VM runtime packs. |
| `bun run release:local` | Build the app and Gateways against the local feed. If plugin or VM contracts no longer fit, rebuild the marketplace first. |
| `bun run release:local:all` | Run the two steps in order, stopping on failure. Both receive the flags and read their own. |
| `bun run publish:plugins` | Write non-bundled plugins to `plugins/marketplace.json` without VM packs. |
| `bun run release:server` | Serve updates and the marketplace for the Local channel. Add `-- --tailscale` to also serve on the Mac's Tailscale address. |

The app build includes the signed Mac app, Linux AppImage and .deb, and
their Gateways. Under `download/outer-v<version>/` it includes place packages
for the host and Linux arm64 and x64. The catalog names the hosted Linux
Gateways (`outer-hosted-gateway-<version>-<target>.tar.gz`, arm64 and x64).
`-- --no-linux` produces a Mac-only build that cannot install hosted computers.
Prices come from models.dev with the checkout as fallback. The checkout's
table stays unchanged.

Local builds compile each Gateway target once in parallel, alongside hosted
Gateways and desktop apps. Public builds compile each twice and reject
differences. Local Mac signing omits the timestamp and individual signatures
for Chromium `locale.pak` files already sealed by the framework.

VM packs cover Apple Virtualization, macOS VM setup tools and the Firecracker
arm64 and x64 files built in Docker. They need no Gateway build. The guest
images contain neither Outer's exec server nor runtime. Packs build in parallel
and are reused when plugin inputs, VM and runtime contracts, release scripts,
Bun and version pins match. Even a rebuilt pack can reuse the Apple Linux disk
or Firecracker root disk if its Docker inputs and image-building plugin files
are unchanged.

- `-- --force-vm` rebuilds every pack and image. `-- --no-vm` builds plugins only.
- Repeat `--exclude <plugin id>` to omit plugins. Excluding `place-firecracker`
  skips its pack and preserves the existing one in the feed.
- `-- --root <folder>` directs the marketplace to another folder.
- For a Mac app and marketplace without Firecracker, run
  `bun run release:local:all -- --no-linux --exclude place-firecracker`.

## Release notes

Run `bun run release:notes` for the next beta from `HEAD`. Use
`-- --ref <revision>` for another commit, `-- stable` for promotion since the
last stable or `-- --to <folder>` for a local publication. The list includes
the first sentence of commits affecting shipped packages, products and
plugins. It skips the environment driver, scripted servers, Storybook,
scenarios and seals.

When asked to write notes, turn that list into a short page of highlights
grouped by what a person uses. Commit `release-notes.md` at the repository
root before publishing. The release page uses this checkout's notes, even
for promotion. Preflight rejects missing, empty or over-40,000-character
notes. Hosted computers read at most 1 MiB of the ten-page GitHub feed.
Repeated notes, including the beta's notes for promotion, require `--force`.

## Plugin marketplace

The app reads its own channel's catalog. Publish compatible plugins before
cutting an app release. **Promote stable plugins before the stable app.**

- `bun run release:publish:plugins -- beta` builds over the beta catalog,
  falling back to stable before the first beta. It runs
  `release:local:plugins -- --root <staging>` and accepts `--no-vm`,
  `--force-vm` and repeated `--exclude <id>`. `OUTER_PUBLIC_PLUGINS_ROOT`
  defaults to `~/.local/share/outer-public-plugins` for VM pack reuse.
- `bun run release:publish:plugins -- stable` promotes without rebuilding.
  The latest release covers the beta's newest Gateway contract and the
  previous stable contract for apps awaiting updates. It includes images and
  documents and references the beta releases' files. It tags the beta
  snapshot and fast-forwards the plugin repository's `main`.
- For a folder publication use `--to <folder> [--base-url <url>]`.
  Each public upload gets six attempts with increasing waits. Resume with
  `bun run release:publish:plugins -- beta --resume <tag>` to upload only
  missing files without rebuilding.

Beta publication snapshots `capabilities/plugins` on the plugin repository's
`beta` branch, applying its `.mirrorignore` and putting each plugin at the
root. It tags the pre-release on that snapshot, uploads only new files under
flat content-addressed names and attaches `VM-IMAGES-NOTICE.md`. The catalog,
`provisions.json` and `firecracker.json` reference full addresses. It updates
the `plugins-beta` release with these documents, images and `publication.json`
(tag, source commit and snapshot), writes the catalog last and prunes
unreferenced files. Beta apps read `releases/download/plugins-beta/marketplace.json`.
Stable apps read `releases/latest/download/marketplace.json`.

## App publication

### Beta

Run `bun run release:publish -- beta`. Preflight checks prerequisites including
the published plugin catalog before making changes.

1. Commit changed store and contract seals and updated models.dev prices.
   The script never commits the version. It builds the commit in a temporary
   clone as the next `<base>-beta.<n>` after the newest beta. Use
   `--base <x.y.z>` for a new base or `--version <x.y.z-beta.n>` for an
   explicit version.
2. Build six Gateway targets, hosted Gateways with the signed hosted note,
   signed and notarized Mac apps and Linux AppImage and .deb (arm64 and x64),
   native archives, `install.sh` and the `outer-place-<platform>-<arch>.tar.gz`
   packages used by `install.sh --place`.
3. Sign and verify the manifest and confirm before uploading (`--yes` skips
   the prompt). Push the source snapshot without `capabilities/plugins` to
   the release repository's `beta` branch. Tag the pre-release there and
   publish it. Push the source tag and any seal commit only after publication.

### Stable

Run `bun run release:publish -- stable` to rebuild the commit named by the
newest public beta's signed manifest as `<base>` and mark it latest. This
creates no new source commit. It requires a public beta and an unreleased
base version. Tag the beta snapshot. After publication, fast-forward `main`
without force and make it the default branch.

Only for an emergency cut from the current commit, use
`bun run release:publish -- stable --from-head --version <x.y.z>`. This pushes
its own snapshot to `beta` first.

### Destinations

The root `package.json` names `outerReleaseRepository` and
`outerPluginRepository`. Configure them with
`bun run configure:public-release-source -- --repository <owner/name> --plugin-repository <owner/name>`.
For trials use `--plugin-catalog <url>` or `--mirror <local bare repository>`.
`--to <folder>` writes `releases/download/<tag>/`, `releases.atom` and
`releases/tag/<tag>.md` locally.

## Standalone tools

### Package builds and flauxde

`bun run release:flauxde -- --to <empty folder>` and
`bun run release:terminals -- --to <empty folder>` build npm packages locally.
Use `--targets` to override `darwin-arm64,darwin-x64,linux-arm64,linux-x64`.
Each platform gets a Bun-compiled binary. Terminals uses baseline x64 builds.
The main package has a Node launcher and either flauxde's Node client, types
and catalog version of Effect or the terminals Bun source and agent skill.
The manifest records SHA-256 hashes for each tarball and packed file.
`bun run release:cryo -- --to <empty folder>` also builds locally.

For flauxde publication add `--publish`. Commit its files first and check
npm login and staging support. The command checks the main package version,
asks before building (`--yes` confirms), pushes the `HEAD` snapshot to
`outerFlauxdeRepository` on `beta`, moves `main` and tags `v<version>`.
It stages public packages as described below. Rerun to skip published or
staged packages. For trials, `--mirror <bare repository>` changes the mirror
and `--registry <url>` **publishes directly** to the alternate registry.
Only npmjs.com stages.

### Signed tool publication

Use `bun run release:publish:<tool> -- beta` or `-- stable` for `terminals`,
`holo`, `cryo` and `visor`. Run visor preflight below first. Staging requires
npm 11.15.0 or newer on Node 22.14.0 or newer and an npm login.

1. Check prerequisites including mirror branches. Confirm before building
   when sending binaries to Apple, pushing a snapshot or publishing releases
   or packages. `--yes` skips confirmation. For trials, `--to <empty folder>`
   puts the snapshot in `<folder>/source.git` unless `--mirror` overrides it.
   Add `--unsigned-test-build` for ad hoc signing without notarization.
2. Use the package version for stable or the next `<version>-beta.<n>`
   from repository tags. A released stable version cannot receive another
   beta. `--version` specifies a version explicitly.
3. Sign Mac binaries with Developer ID, hardened runtime and
   `scripts/lib/bun-binary-entitlements.plist`. Notarize, pack under
   `.cache/outer/<tool>-publications/<version>/` and push the tool snapshot
   to `beta`. Sign `<tool>-<version>.json` with the Ed25519 Keychain item
   `outermachines-<tool>-signing-key`. Its public key must match
   `packages/<tool>/release-signing-key.pem`. The manifest records the
   destination, public status and SHA-256 of tarballs, packed and release files.
4. Create a GitHub draft on the snapshot with the manifest, signature, public
   key and release files. Terminals includes tarballs. The other three ship
   binaries only on npm.
5. Stage platform packages first and the main package last using
   `npm stage publish` with tag `beta` or `latest`. Staging requires no 2FA.
   Approve the batch in npmjs.com account settings under Staged Packages with
   one 2FA challenge within an hour. npm marks the first version latest even
   if it's a beta.
6. Publish the GitHub release to create `v<version>`. For stable, point the
   main package's npm `beta` tag at the release too (one additional challenge)
   and fast-forward `main`. The main package pins its platform versions.

After a signed manifest exists, rerun with the original channel and
`--resume <version>`. This verifies the retained manifest, files, Developer ID
signing, pinned key, public destination, tool, version, channel and tags and
completes only missing steps. It never rebuilds or promotes a `--to` manifest.

### Package contents and visor preflight

`scripts/lib/standalone-tools.ts` defines each tool's repository, source,
targets and Keychain item. `scripts/lib/tool-packages.ts` handles compilation
and npm packing. `scripts/lib/tool-publication.ts` handles signing, channels
and publication. Platform packages include `NOTICE` and `RUNTIME-LICENSES`
for Bun, JavaScriptCore and WebKit (LGPL-2) and bundled npm packages from the
compile metafile. Use the SPDX AND of shipped licenses and the highest Node
requirement of main-package dependencies for `engines`.

Before publishing visor, run `bun run visor:preflight -- --scenarios` on a Mac
and a KVM Linux host. Preflight snapshots `HEAD` by default, accepts
`--ref <revision>` or `--working-tree` and installs dependencies in an empty
folder. It checks the boundary, typechecks and builds visor, the guest agent,
network card, Firecracker broker and, on Mac, Apple helper. For a separate
Linux host use `--to <folder> --snapshot-only`, copy the snapshot there, run
`bun install` and `bun run preflight`, install that build's broker with
`sudo visor host install --user <uid>` and run `bun run preflight -- --scenarios`.

Build visor release packages on Mac only. `scripts/lib/visor-packages.ts`
targets darwin-arm64, linux-arm64 and linux-x64. Under `share/visor` include
image recipes, guest agent, `visor-init`, the pinned Apple or Firecracker
kernel, config, `pins.json` and licenses. Mac adds the virtualization-entitled
Apple helper and Mac `visor-network`. Linux adds the Firecracker broker and
Linux `visor-network`. The broker starts `visor firecracker-worker`. Include
network card notices and licenses and `THIRD-PARTY-LICENSES` from Go program
metadata (`go version -m`) and the module cache. The main package includes
the Node promise client and types. Release the pinned kernel.org source
tarball and each kernel config named by the package notices.

## Snapshot previews

Run `bun run mirror:preview -- --list` to see files or `-- --compare` to
compare with public `beta`. Select `--plugins`, `--flauxde`, `--terminals`,
`--holo`, `--cryo` or `--visor` for another snapshot. Standalone snapshots
apply the package's `.mirrorignore`, resolve catalog versions and root
typecheck tools, and merge inherited TypeScript settings. Use
`--to <empty folder>` and run `bun install` and `bun run typecheck` in that
standalone snapshot to verify it builds independently.
