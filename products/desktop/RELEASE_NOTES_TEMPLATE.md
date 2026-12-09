# Desktop Release Notes Template

Use this template when publishing desktop artifacts from the unified `outer-v*` release flow.

## Highlights

- Summarize the most important desktop-facing changes in this release.

## Install / Upgrade

- Download the installer or archive for your platform from this release.
- If you are upgrading from a desktop build published before the electron-builder migration, reinstall Outer from this release once. In-app auto-update continuity from older Forge/Squirrel builds is not expected.
- Stable releases publish `latest*.yml`; beta releases publish `beta*.yml`.
- Linux in-app auto-update is supported only when running the AppImage build.

## Verification

- Confirm the release includes the platform installer artifacts for this build.
- Confirm the release includes the correct updater metadata files for the chosen channel (`latest*.yml` or `beta*.yml`).
- Confirm the published artifacts match the platforms enabled in the current release workflow. Today that is macOS only.
- Confirm macOS updater metadata references the matching downloadable assets and that the macOS artifacts are signed and notarized.
