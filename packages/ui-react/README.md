# @outer/ui-react

Outer-owned React presentation primitives, theme bridge, and client styling
pipeline for the Web and Desktop clients. Astryx is the upstream component
foundation and StyleX is the styling language; both are confined to this
package.

## Astryx and StyleX update routine

Astryx publishes `@astryxdesign/core` and `@astryxdesign/cli` as one fixed
group, `@stylexjs/stylex` is a required peer of core, and the StyleX compiler
lives in `@stylexjs/unplugin`. Every version bump follows this routine, and the
whole routine lands as a single change:

1. **Move the Astryx group atomically.** In the root `package.json` workspace
   catalog, set `@astryxdesign/core` and `@astryxdesign/cli` to the same exact
   upstream version. Never bump one without the other, and never use a version
   range — the catalog entry is the one place the version is written.
2. **Pin StyleX beside it.** Set `@stylexjs/stylex` and `@stylexjs/unplugin`
   in the catalog to the same exact version, matching the StyleX line the new
   Astryx release supports (check the release notes and the
   `@astryxdesign/core` peer range). These two entries also move together.
3. **Refresh the lockfile.** Run `bun install` at the repository root. No
   `@astryxdesign/theme-*` package, no `@astryxdesign/build`, and no
   `@stylexjs/eslint-plugin` may enter any workspace manifest: theming is
   generated locally from `src/astryx-theme.ts`, styles integrate through the
   precompiled-CSS path, and the StyleX compiler is the sole StyleX grammar
   authority.
4. **Regenerate the Outer-owned theme artifacts.** Run
   `bun run generate:theme` in `packages/ui-react`. The script invokes the
   upstream-recommended CLI entry at
   `node_modules/@astryxdesign/cli/clients/cli/bin/astryx.mjs` so the optional
   `lab`/`charts`/theme peers are never installed. Commit the regenerated
   `generated/` output with the bump.
5. **Re-review owned copies.** If the release changes an upstream component
   this package has swizzled into its own source, re-review the Outer-owned
   copy against upstream before landing.
6. **Verify.** Run `bun run check:theme` in `packages/ui-react`, then run
   `bunx --bun turbo run typecheck --filter=@outer/ui-react` and `bun run lint`
   from the repository root. New behavioral coverage must use end-to-end
   scenarios as defined in the root `AGENTS.md`.

The catalog pins, the refreshed lockfile, the regenerated artifacts, and any
required source updates are one commit — a bump is never split across changes.
Update this routine in the same change whenever the verification steps change.
