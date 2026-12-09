# Building Outer from source

The workspace uses **Bun 1.4.5**, pinned in `.bun-version`. Bun runs the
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
| `bun run dev:docs`     | Run the docs site                             |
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

## Repository map

| Area                 | Location                                                                          | Responsibility                                                     |
| -------------------- | --------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Product composition  | `products/outer`                                                                  | Outer's identity, plugin roster and entrypoint                     |
| Gateway and runtime  | `packages/distro`, `gate`, `gate-adapters`, `services`                            | Tasks, permissions, contracts, persistence, runtime services       |
| Invocation execution | `packages/invocation-kernel`, `invocation-runtime`, `invocation-runtime-protocol` | Attempt lifecycle and host-to-sandbox communication                |
| Places               | `packages/visor`, `exec-server`, `process-environment`                            | Place lifecycle, the exec server and process environments          |
| Fleet and durability | `packages/fleet-computer-provider`, `fleet-virtual-endpoint`, `fencing`, `settlement` | Paired computers, computer providers, fencing and settlement   |
| Clients and SDKs     | `packages/sdk`, `api-client`, `cli`, `authoring`, `processor`, `spaces`, `tools`  | Gateway clients, the `outer` commands and APIs for extending Outer |
| Tool programs        | `packages/tool-program-runtime`, `artifact-runtime`                               | Bounded tool programs and the pages agents make                    |
| Application          | `packages/constellation`, `client`, `companion-client`                            | The shared app, its framework and pairing                          |
| Presentation         | `packages/design-contract`, `ui-react`, `plugin-ui`                               | Design contracts, React components, plugin presentation            |
| Shared foundations   | `packages/transcript`, `utils`, `effect-sqlite-bun`, `effect-drizzle-sqlite`      | Transcripts, utilities, Effect and Drizzle persistence             |
| Testing              | `packages/environment-driver`, `flauxde`, `scripted-tailnet-server`               | Driving a real Outer end to end, with scripted models and networks |
| Capabilities         | `capabilities/plugins/*`                                                          | Agents, tools, integrations, sandboxes and VM providers            |
| Apps                 | `products/desktop`, `web`, `docs`                                                 | The Electron and browser apps, and the docs site                   |

Names after the first path in a cell share its parent folder.
