# `@outer/authoring`

Plugin and provider authoring for Outer, with the scripts that create, try and prepare plugins.

The package is not published to a registry. Use it from a checkout of the Outer repository, which is a Bun workspace.

## Quick start

A plugin is a folder. Its `package.json` names the entry file, and Outer loads
that file from source with no build step:

```json
{ "name": "weather", "type": "module", "outer": { "entry": "index.ts", "api": "6.0.0" } }
```

```ts
import { Effect, Schema } from "effect"
import { definePlugin } from "@outer/authoring/plugin"

export default definePlugin({
  id: "weather",
  description: "Tells the weather.",
  tools: {
    weather: {
      description: "Tells the current weather in a city.",
      input: Schema.Struct({ city: Schema.String }),
      annotations: { readOnly: true },
      run: ({ city }) =>
        Effect.tryPromise({
          try: () => fetch(`https://wttr.in/${city}?format=3`).then((r) => r.text()),
          catch: (cause) => new Error(String(cause)),
        }),
    },
  },
})
```

`definePlugin()` is the one entrypoint for plugins. It takes `tools`, `hooks`
(`beforeToolCall` and `afterToolCall`), `triggers`, `promptSections`,
`providers` and `declare`, and every function it takes returns an Effect. A
trigger becomes a standing root Task that the Space declares, with its
`title`, `on` and `goal`. `declare` returns more such declarations for a Space.

`promptSections` adds
sections to the system prompt of each Space that has the plugin on: fixed texts
by key, or an Effect that receives the plugin's data and the names of the tools
the Task holds, never its goal. Fixed texts are written into the prepared
plugin, so a Gateway reads them without starting the plugin, on any computer;
an Effect runs in the plugin on the computer planning the turn, and a plugin
that cannot start there, such as a VM place whose runtime packs that computer
lacks, has its sections left out of that turn. Write them as plain statements;
they grant nothing.

The entry file may import any file in its folder, Node's built-in modules,
`effect`, and `@outer/authoring/plugin`; the gateway supplies its own copies of
the last two. Any other package must be vendored or bundled
into the folder, because a computer never installs packages when it loads a
plugin. Outer runs a checked copy of the folder rather than the folder itself,
so an edit takes effect only when it is installed again, and an import whose
name is computed at runtime fails the same way instead of being installed. A
load error is one sentence that names the file.

A tool may not have the name of one of Outer's own tools: `create_task`,
`update_task`, `task_files`, `search_tasks`, `read_task`, `send_message`,
`react`, `request_location`, `draft_config`, `raise`, `places`, `models` or
`spaces`. Preparation, and loading a plugin from its source folder, refuse it,
naming both.

A declaration's `effects` lists the outward tools its Task may call, each as
`{tool, target}`. A target's fields name top-level arguments of the call, and
each matches only when that argument's text is exactly the field's value: a
string as written, a number or boolean as its text, and an object or list as
its canonical JSON. `$root` stands for the Task's own root Task's id and
`$delivery.<field>` for a field of the delivery that started the Task. Nothing
inside a nested argument is matched on its own, and a call that leaves the
argument out does not match: `{"tool": "react_to_message", "target":
{"chatJid": "$delivery.thread"}}` allows a call whose own `chatJid` argument is
the thread the Task's delivery came from. For `send_message`, `react` and
`request_location` the fields are those of the destination the call speaks to,
such as `{"taskId": "$root"}` for the Task's own conversation.

## Scripts

From the repository root:

- `bun run create:plugin <folder>` writes a new plugin with a tool, a hook, a
  trigger and a prompt section. `--id`, `--display-name` and `--description`
  set its manifest; the id defaults to the folder's name. It refuses a folder
  that is not empty unless you pass `--force`, and prints the command that
  tries its tool.
- `bun run --cwd packages/authoring try:tool <folder> <tool> '<input JSON>'`
  runs one tool from source without starting a Task. A relative folder is read
  from `packages/authoring`, so give an absolute path.
- `bun --conditions=development packages/authoring/scripts/prepare-plugin.ts capabilities/plugins/<plugin-name>`
  prepares a plugin in the workspace and prints the folder it wrote under
  `.cache/outer/prepared-plugins/`.

## Providers

A provider is a service a plugin runs. `Provider.make()` builds one from a
`providerId`, a `scope` (`user` unless you set `gateway`, `space` or `run`)
and its `capabilities`. A provider may also give `resolveState`,
`createRuntimeLayer` or `start`, and an executor plugin lists its executors in
`processors`. Pass providers to `definePlugin({ providers })`.

A capability that satisfies a capability protocol carries the protocol's
`ref`, and the provider spreads in the protocol module's `.provide(...)`,
which wraps a plain implementation into the protocol's runtime service.
Preparation checks every protocol ref against the registry in
`@outer/services/protocols`.

### Capability types

| Type | Purpose |
| --- | --- |
| `http_route`, `auth_handler` | HTTP handlers and sign-in flows. |
| `command` | Commands, with `kind` `cli`, `assistant`, `runtime` or `channel`. |
| `processor` | A harness and its executor. |
| `execution_surface` | What a run targets, such as Code Mode. |
| `model_catalog`, `price_table`, `model_access_provider`, `model_graph_provider`, `model_provider`, `credential_provider_registry` | Models, their prices and the accounts that reach them. |
| `place`, `workspace_provider`, `folder_kind_provider` | Where Tasks run and the Folders they work in. |
| `evidence_search_provider`, `transcription_service`, `dictation_service`, `image_service` | Search ranking, speech and images. |
| `managed_mcp_server`, `managed_app`, `managed_app_server` | Servers and apps Outer runs for the plugin. |
| `tool_ui`, `composer_source`, `skill`, `space_import`, `space_module`, `database_table`, `metadata` | Other contributions to the app, Spaces and the store. |

### Place providers

A `place` capability declares `trust: "verified_host_extension"`. Its provider
implements `PlaceProviderApi`: `capabilities` reports the provider's profiles,
and `prepare`, `releasePrepared`, `launch`, `launchSuccessor` and `release`
run places. Each `PlaceProfile` states its `confinementClass`,
`enforcementMechanisms`, `brokerSupport`, `environmentProjectionClasses`,
`recoverySupport` and `validatorRequirement`. Run `runPlaceConformance` with a
`PlaceConformanceFixture` against the provider before advertising a profile.

### Credentials

A provider's runtime context holds `credentialRefs`, which say whether an
account is connected and give a reference to it, never the secret. A request
that needs the credential goes through the context's `hostHttp`.

## Authoring helpers

- `buildProviderDefinition()`, `toPluginProviderModels()`, `apiKeyMethod()`,
  `oauthMethod()`, `oauthMethodFromProvider()` and `PROVIDER_API_KEY_SENTINEL`
  help construct model provider plugins consistently.
- `parsePluginSettings()`, `parseJsonWithSchema()` and `executeRuntimeTool()`
  cover the shared validation and runtime-context steps plugin authors
  otherwise repeat.

## Entrypoints

| Entrypoint | Contents |
| --- | --- |
| `@outer/authoring` | `tool`, runtime definitions, provider helpers, place provider types and the full plugin type surface. |
| `@outer/authoring/plugin` | `definePlugin`, its types, `Provider`, and `isPluginDefinition`. |
| `@outer/authoring/runtime` | `Provider`, `isPluginDefinition` and the settings and runtime-tool helpers. |

## Related packages

- `@outer/processor` holds the executor contract an executor plugin implements.
- `@outer/services` holds the capability protocols providers satisfy.
- `packages/distro` loads and runs plugins; `packages/gate` holds the contracts
  they cross.
