<p align="center">
  <img src="./products/desktop/assets/app-icons/icons/256x256.png" width="80" height="80" alt="Outer logo" />
</p>

<h1 align="center">Outer</h1>

<p align="center">Agents for you.</p>

<p align="center">
  <a href="https://github.com/OuterMachines/outer/releases"><strong>Download</strong></a> ·
  <a href="https://outer.computer">Website</a> ·
  <a href="https://outer.computer/getting-started/">Docs</a> ·
  <a href="#build-from-source">Build from source</a>
</p>

```bash
curl -fsSL https://outer.computer/install.sh | sh
```

<p align="center">
  <img src="./.github/readme/hero.jpg" width="100%" alt="The Outer app: a Space for each part of someone's life down the left, a conversation answering &quot;What did I miss?&quot; with the work finished while they were away, and the Space's scheduled and completed Tasks on the right" />
</p>

Outer puts agents to work where you want them and how you want them.

Give everything its own always-on agent: one for your site, one for your inbox,
one for the trip. Each keeps its own memory, tools and computers, works while
you're away and asks before it acts. Hand one a task and it comes back when it
needs you or when the work is done.

It runs Claude, Codex, Cursor, OpenCode and Pi on the subscriptions you already
pay for, on computers you own.

> [!NOTE]
> Outer is in alpha. Expect rough edges, and expect things to change between
> releases.

## What you get

- **As many agents as you want.** Each Space is an agent of its own, with its
  own conversation, memory, tools, computers and rules. Make one a coding
  agent, another a personal assistant, another a software factory.
- **Whole tasks, not single prompts.** Run many at once. A task splits big work
  into tasks of its own, waits on them and picks up the results.
- **It starts on its own.** On a schedule, when a message arrives, when a folder
  changes or when another task finishes.
- **Your computers, as one.** Your Mac, the Linux box in the office, a VM or a
  computer in the cloud. Pair them and they act like one, and the work carries
  on with your lid closed.
- **Your subscriptions.** Agents run natively on the accounts you already pay
  for, and each Space chooses its own.
- **Your tools.** Add plugins, connect MCP servers and write skills. Each Space
  gets only the tools you give it.
- **It works the way you want.** If you don't like how something works, ask.
  Outer drafts the change and you approve it.
- **It answers to you.** It asks before it changes its rules, its tools, its
  accounts or where it works. Access you grant is scoped and ends on its own.
  Keys stay on your computers, never shown to an agent, and every step is on
  the record.

Each agent can also remember what you tell it, browse in a browser of its own,
sign in with passwords it never sees, show its work as pages you open from the
chat, share the dev servers it starts as links on your other devices, and stop
at the daily spending limit you set.

## Install

### Desktop app

[Download Outer](https://github.com/OuterMachines/outer/releases) for macOS or
Linux.

| Platform | Builds                                |
| -------- | ------------------------------------- |
| macOS    | `.dmg` for Apple silicon and Intel    |
| Linux    | AppImage and `.deb` for x64 and ARM64 |

Windows is not supported yet.

### Command line

For a server, or a computer you'd rather run without the app, the install
command at the top installs the `outer` command under `~/.outer`, after
checking the download against Outer's signing key. Then:

```bash
outer start
```

Outer starts in the background and opens in your browser. On a new install it
prints a setup code for your first account. `outer install` sets Outer up as a
launchd or systemd service, and `outer status`, `outer logs` and `outer stop`
do what they say.

### First run

Setup walks you through it: create your account, choose your agents and connect
the accounts you use them with.

To add another computer, install Outer on it and choose **Add this computer to
my Outer** during setup. A CI runner or a server can also lend itself to a Space
without a full install; see
[Join a machine](https://outer.computer/join-a-machine/).

## How it works

| Word          | What it is                                                                                                                                                 |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Space**     | An agent of its own: a conversation, memory, tools, computers and rules.                                                                                   |
| **Task**      | A piece of work handed to a Space. Tasks split into child Tasks, wait on each other and repeat on schedules.                                               |
| **Attempt**   | One try at a Task's goal. A retry is a new Attempt.                                                                                                        |
| **Journal**   | The record of what happened: transcripts, files, decisions and outcomes. A Task's status is read from it.                                                  |
| **Computers** | The machines your Outer runs on. Each runs a Gateway, and paired Gateways act as one.                                                                      |
| **Places**    | Where a Task's commands run: a sandbox, a VM, your own computer or a joined machine.                                                                       |
| **Plugins**   | Agents, tools, integrations and VM providers. Outer's own product is a list of plugins, and yours load the same way.                                       |

## Documentation

- [Getting started](https://outer.computer/getting-started/)
- [Join a machine](https://outer.computer/join-a-machine/)
- [How Outer is kept safe](https://outer.computer/reference/security/)
- [API reference](https://outer.computer/api-reference/)
- [Plugin authoring](packages/authoring/README.md),
  [Processors](packages/processor/README.md) and
  [Spaces](packages/spaces/README.md)

## Build from source

The workspace uses **Bun 1.4.4**, pinned in `.bun-version`. Bun runs the
backend, workspace scripts and tests; you don't need a separate Node.js.

```bash
bun run --bun setup
```

```bash
bun run dev:desktop
```

`bun run dev:web` runs the same app in a browser instead. The first launch
builds and caches the Gateway executable, so it takes a while; later launches
reuse it until its sources change.

| Command                | Purpose                                       |
| ---------------------- | --------------------------------------------- |
| `bun run dev:desktop`  | Run the Electron app and its Gateway          |
| `bun run dev:web`      | Run the web app and its Gateway               |
| `bun run build`        | Build the workspace through Turbo             |
| `bun run typecheck`    | Typecheck the workspace through Turbo         |
| `bun run lint`         | Run Oxfmt and Oxlint                          |
| `bun run format`       | Format with Oxfmt                             |
| `bun run generate:sdk` | Regenerate the Gateway API, SDK and reference |

[AGENTS.md](AGENTS.md) has the rest: the end-to-end-only test policy, which
packages to rebuild after a change, how plugins are prepared and how releases
are cut. The public repositories hold a snapshot of the source for each
release, the plugins apart from the rest; [the mirror notes](scripts/public-mirror.md)
say what each leaves out.

<details>
<summary><strong>Repository map</strong></summary>

| Area                 | Location                                                                                      | Responsibility                                                             |
| -------------------- | --------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| Product composition  | `products/outer`                                                                              | Outer's identity, plugin roster and entrypoint                             |
| Gateway and runtime  | `packages/distro`, `gate`, `gate-adapters`, `services`                                        | Tasks, permissions, contracts, persistence, runtime services               |
| Invocation execution | `packages/invocation-kernel`, `invocation-runtime`, `invocation-runtime-protocol`             | Attempt lifecycle and host-to-sandbox communication                        |
| Places               | `packages/place-kernel`, `exec-server`, `process-environment`                                 | Place lifecycle, the exec server and process environments                  |
| Fleet and durability | `packages/fleet-computer-provider`, `fleet-virtual-endpoint`, `fencing`, `settlement`         | Paired computers, computer providers, fencing and settlement               |
| Clients and SDKs     | `packages/sdk`, `api-client`, `cli`, `authoring`, `processor`, `spaces`, `tools`               | Gateway clients, the `outer` commands and APIs for extending Outer         |
| Tool programs        | `packages/tool-program-runtime`, `artifact-runtime`                                           | Bounded tool programs and the pages agents make                            |
| Application          | `packages/constellation`, `client`, `companion-client`                                        | The shared app, its framework and pairing                                  |
| Presentation         | `packages/design-contract`, `ui-react`, `plugin-ui`                                           | Design contracts, React components, plugin presentation                    |
| Shared foundations   | `packages/transcript`, `utils`, `effect-sqlite-bun`, `effect-drizzle-sqlite`                  | Transcripts, utilities, Effect and Drizzle persistence                     |
| Testing              | `packages/environment-driver`, `scripted-model-server`, `scripted-tailnet-server`             | Driving a real Outer end to end, with scripted models and networks         |
| Capabilities         | `capabilities/plugins/*`                                                                      | Agents, tools, integrations, sandboxes and VM providers                    |
| Apps                 | `products/desktop`, `web`                                                                     | The Electron and browser apps                                              |

Names after the first path in a cell share its parent folder.

</details>

## License

Copyright 2026 John Osman-Short.

Licensed under the [Apache License, Version 2.0](LICENSE). See
[NOTICE](NOTICE) for attribution.

Outer is alpha software, provided as is and without warranty, as the license
sets out. The names and logos of other products in this repository are
trademarks of their owners; Outer is not affiliated with or endorsed by them.
