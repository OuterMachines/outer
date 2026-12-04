# Onboarding UI fixture

From the repository root:

```sh
bun run dev:onboarding:web
bun run dev:onboarding:desktop
```

Both commands use the real shared UI with in-memory fixture services. The flow
starts at the loading screen, then shows welcome and sign-up or connect. After
sign-in, the fixture opens a dedicated onboarding view with the same header,
avatar, and composer as Space thread, without sidebars or navigation. The conversation
starts with a welcome message and a choice to create an account or connect.
Selecting either option opens its account fields in a message bubble; Back returns to
the choice. Valid account details advance to the accent picker, then bot name and
avatar. Appearance and identity remain visible as completed steps during agent
selection, plugin installation, account connections, and model selection.
The initial list uses the setup fixture’s ready/local detection results, selected
by default. Users can toggle them or use Add more agents for other choices.
Confirm advances straight to plugin review, combining the 14 defaults with selected
agents, deduplicated by plugin ID. Agent/provider plugins remain outside the default
set. Review & add opens the marketplace in a modal with search and filters.
After simulated installation, a separate Connect your accounts bubble lists connection methods
from installed plugins and imports from detected agents. This includes Claude setup
tokens, API keys, and sign-in previews. There is no provider selection step before plugins. Imports use the existing whole-source command,
merge shared user accounts by connection identity, and leave harness preferences
unchanged. Agents added manually do not offer local imports unless detected.
Confirming account connections loads the available models automatically and opens
model selection. Task and auto approve pickers use actual models; permission-only
models appear only in auto approve. Back returns to account connections. There
are no separate refresh or connect-account buttons.
The model step also selects a voice default. The OpenAI plugin plus a connected
ChatGPT/OpenAI account exposes its matching GPT Live route. An untouched choice
prefers the connected login; explicit selections and None are preserved.
The 14-color accent picker previews message and composer colors and updates
portaled controls. Bot setup is prefilled with Otto and its avatar. Name edits and
local avatar uploads update the space header live. Images are limited to
PNG/JPG/WebP/GIF up to 5 MB, and temporary object URLs are released when replaced
or unmounted. Model confirmation opens a final message with Back and Create “BOTNAME”.
Back preserves the selections for editing. Create saves the identity and model
defaults in the fixture, fades out onboarding, and fades in the actual Space view
with the chosen name and avatar. Uploaded avatars survive the transition. This
does not create a persistent Space.
The fixtures are in `onboarding-plugins-fixture` and `onboarding-accounts-fixture`.
These interactions are UI previews only: installation and provider authentication
are simulated, and no real credentials are read or saved. Account submission and
the composer remain inactive. Use
`?onboarding=legacy` to inspect the existing setup wizard instead.
Use any nonempty dummy username and password. Sign-up still checks password
confirmation; Connect requires a URL, such as `https://fixture.invalid`.
The fixture does not create accounts, connect to that URL, or install a VM.

Reload the page or desktop renderer to restart the complete flow. Source edits
hot-reload through the existing development servers. Ordinary
`dev:client-fixture` commands continue to open directly into the application.

## Scenarios

Append query parameters before the `#` in the web preview URL. These also work
in the desktop fixture renderer's development URL.

| Query | Behavior |
| --- | --- |
| `?startup=slow` | Keep the initial loading screen visible for five seconds. |
| `?startup=failed` | Fail startup once; Retry connection returns to welcome. |
| `?login=failed` | Fail the first sign-up or connect submission; retry succeeds. |
| `?onboarding=setup` | Skip login and start at agent setup. |
| `?codex=ambient` | Show an existing Codex connection. |

Combine cases with `&`, for example `?startup=failed&login=failed`.
The onboarding preset otherwise starts Codex signed out and uses Outer as the
identity. The simulated device-code sign-in finishes
after its fixture polling delay; no real provider login is needed.

Focused fixture lifecycle checks:

```sh
bun run --cwd products/web test src/client-onboarding-fixture.test.ts
```
