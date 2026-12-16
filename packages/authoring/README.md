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
`update_task`, `task_files`, `search_tasks`, `read_task`, `search_history`,
`query_history`, `send_message`, `react`, `request_location`, `draft_config`,
`raise`, `places`, `models` or `spaces`. Preparation, and loading a plugin from its source folder, refuse it,
naming both.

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
  `.cache/outer/prepared-plugins/`. It refuses a folder outside the checkout,
  saying so: a plugin in its own folder needs no preparing, and installs from
  that folder with **Add local plugin** in Outer's plugin settings
  (`productPlugins.folders.change`), which loads it from source.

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

### Execution of managed MCP tools

A tool on a `managed_mcp_server` can opt into an `execution` policy.
Leave it out to keep the server's existing routing. Choose a mode for each
tool according to the state it needs.

| Mode | Where the tool runs |
| --- | --- |
| `current` | In the Task's active Place, which must host the server. |
| `hosted` | At the Gateway that runs the service. Set `runs` to `gateway`. |
| `pinned` | With a device, App Place, Place session or Gateway handle. |
| `distributed` | In an independent job on an eligible worker. |

The first three modes use `network: "inherit"` and the host's existing
permissions. Only independent jobs have private job files. The current
worker supports a sealed stdio server with `network: "locked"`. It refuses
external processing, brokered network access and external effects. Keep
operations that need a live session or a credential on their authorized host.

For example, a tool that reads a committed image and stages a preview can
declare the following `execution` value.

```json
{
  "mode": "distributed",
  "residency": "fleet",
  "network": "locked",
  "effects": "staged",
  "retry": "idempotent",
  "files": {
    "source": { "direction": "input", "key": "source" },
    "output": { "direction": "output", "key": "preview.png" }
  }
}
```

Declare both arguments in the input schema. A Code Mode caller can pass
`folder("drafts").file("image.png", { revision })` for the source and
`volume("renders").file("thumb.png", { expected: { kind: "absent" } })`
for the output. The worker receives the relative paths `source` and
`preview.png` in its own directory. Write the output at that path. Outer
owns the file markers, verifies the transfers and checks the caller's current
grants. Put large results in files. The serialized tool result can contain
at most 256 KiB of text, structured content and media combined.

Use `require` for mandatory worker capabilities and `resources` for minimum
CPU in millicores and memory in bytes. A `prefer` value of
`{ "accelerator": "gpu" }` allows CPU fallback. A GPU requirement also
needs an authorized device in `require.devices`. A `local` residency limit
keeps processing on the caller's computer. A `fleet` policy permits only
computers the Space and Task can use.

A wrapper can name `image_service` or `transcription_service` in
`execution.provider` and set the corresponding `image` or `transcription`
flag on the tool. The Space selects the provider. The service's
`execution.serverId` identifies a managed server in its plugin with the same
tool name and input and output schemas. Both policies apply, including the
stricter review hints. The worker receives the operation ID, selected
provider and selected model, when present, in MCP request metadata under
`outer/call`, `outer/provider` and `outer/model`.

An independent call returns its receipt in `details.job`. Use `work()` to
find a Task's jobs and `wait({ receiptId })` to recover a result. Inspect
`outputs["preview.png"].stageId` on the receipt. Waiting keeps a Volume
stage private and records a Versioned Folder change for the Task. A
separate authorized `publish` or `merge` makes the output shared. If a
worker reports `needs_review`, reconcile its effects before retrying.

#### Transcription and data location

Choose a `transcription_service` in the Space. A service for committed
files declares a distributed server, a locked network and `local` or
`fleet` residency. Its server implements `transcribe_file`. A local
restriction on either side limits the job to the caller's computer.
Fleet processing still requires an eligible, authorized worker.

```js
const result = await tools.transcription.transcribe_file({
  source: volume("recordings").file("interview.wav"),
  mimeType: "audio/wav",
})
const transcript = result.details.structuredContent.text
```

For a recording in a Place use `transcribe_audio` with a path. Hex runs
locally and requires a local recording and a ready model on this computer.
A hosted service that sends audio off the computer needs explicit external
processing permission and brokered access. If the selected service cannot
meet those conditions, the call fails before reading the recording.

#### Handles across computers

Declare the argument that identifies a handle on the server. A Place
server returns `{ id, action: "create" }` under `_meta["outer/handle"]`
when it opens a session. Give every session a fresh ID. Return the same ID
with `action: "close"` when closing it. Another turn of the same Task
can then use the ID to reach the original computer, Place and VM. If the
session is gone, return a clear error. Only an explicit open should start a
replacement.

A Place server can also return up to 64 live IDs in
`_meta["outer/listed-handles"]` when a listing reveals sessions this Task
created indirectly, such as pop-up tabs. List only sessions visible to the
calling Task in that Place. Omitting an ID from a listing leaves its
existing binding unchanged.

A Gateway server can opt into `routing: "origin"` for handles whose state
stays on one Gateway. The host must support the whole route, including
attachments, observations and notifications. If even one tool on that
server requires local processing, an automatic child that inherits its
handle stays on the host. A child can inherit a handle within the same
Space when its identity and the handle's sharing rules allow it.

A route may repeat an unanswered tool call with the same `outer/task` and
`outer/call` metadata. For a mutation, commit the result with its effect.
On a repeat, check that the tool and arguments match before returning that
result, including any handle metadata. Refuse a different request under the
same ID. Reads should report the current state.

### Place providers

A `place` capability declares `trust: "verified_host_extension"`. Its provider
implements `PlaceProviderApi`: `capabilities` reports the provider's profiles,
and `prepare`, `releasePrepared`, `launch`, `launchSuccessor` and `release`
run places. Each `PlaceProfile` states its `confinementClass`,
`enforcementMechanisms`, `brokerSupport`, `environmentProjectionClasses`,
`recoverySupport` and `validatorRequirement`. Run `runPlaceConformance` with a
`PlaceConformanceFixture` against the provider before advertising a profile.

#### Disposable commands on a Place

A Place driver can provide a fresh Linux guest for a declared command.
The Gateway selects the Place, checks authority, reserves resources, transfers
declared files, validates execution evidence and owns cancellation and
publication. The driver can boot an image, restore a clean snapshot or branch
prepared state.

Include `DISPOSABLE_JOB_BROKER` (`declared_job:disposable.v1`) in the
profile’s sorted, unique `placeCapabilities.brokers`. Advertise a Linux guest,
a compatible Outer exec server and runtime target, a `kernel_local` validator
independent of the provider, `isolated_cell`, `packet_only` and `place_owned`.
The profile must deny direct network access, enforce its filesystem profile
and resource limits, and authenticate the local transport. Only advertise the
broker when the installed driver implements all of these steps.

1. Read `preparation.disposableJob` in `capacity` and `prepare.boot`. Its
   `reservationId` names one execution. Its `resources` and the preparation
   deadline bound the work. The Task ID identifies the owner and does not
   authorize access to the Task’s workspace.
2. Report a positive charge in `units` against a consistent `limit` shared by
   the provider’s jobs, running Places and spares on this computer. `active`
   can also cap the number of instances. The Gateway checks this budget when
   acquiring the lease. CPU, memory and storage reservations describe the
   full logical request. At admission the worker sums the CPU and memory
   reserved by active declared jobs across all providers on that computer.
   An elastic provider may count shared pages once in its own budget if it
   independently enforces the aggregate budget and each guest ceiling.
   Account for private writes, growth and overhead. Current resident memory
   alone gives no guarantee that a job will fit.
3. Start with private writable state, no previous job data, no host or Task
   mounts, no credentials and no external network device. Use the reservation
   ID as the fresh dial-in `instanceKey`. Connect the supplied exec server
   through that instance’s local relay. Set setup to `ready`. On
   `prepare.take`, return the live `instanceId`, environment digest,
   recovery handle and the reservation ID in `PlaceDriverPrepared.disposableJob`.
   Never hand over a running Task runtime. If the guest uses a forwarded
   Unix socket, ask for `jobSocket: true` in `host.dialIn` and forward the
   returned `jobSocketPath` to that guest alone. Give the exec server the
   instance credential over private input and use `relaySocketPath` for the
   prepared endpoint. A driver needing a control socket can use
   `placeDriverControlSocketName(instanceId)` in the notification socket
   directory. If a local process exclusively hosts the guest, call
   `host.dialInLaunched({ instanceId, processId })` as soon as it starts.
   Outer records the process birth identity so it can confirm exit after a
   restart. Never register a shared daemon or the driver itself.
4. Keep the guest available until close or expiry. Handle `prepare.abort`,
   `close`, `release` and worker loss by stopping the instance and discarding
   its writable state. A job cannot return to the Task, remain as a spare or
   resume another command. Cleanup must tolerate duplicate delivery. Only
   acknowledge close once the environment has been retired. The worker holds
   the capacity lease until it can confirm retirement. An unconfirmed stop
   leaves the receipt in `needs_review` and publishes nothing.

The guest needs a private writable `/workspace`, support for the exec
server’s Linux isolation primitives and system tools on
`/usr/local/bin:/usr/bin:/bin`. The worker checks the supplied binary,
challenges the guest, verifies the executable under the command identity
and transfers only declared files. No idle guest boots for discovery.
A cold image has unknown executable availability. Select the Place explicitly
to verify the command in the fresh guest. A running Task, its setup and its
Runtime Packs do not prove what a new guest contains. Version 1 refuses
mandatory Runtime Packs in a disposable guest.

A Place’s devices describe what its environment can use. They do not grant
access. A GPU needs owner authorization, a trusted inventory for the specific
profile and a live capacity check. The current adapter verifies Linux host
render devices. A guest needs its own discovery and launch-time device
validation before it can offer a GPU. A required GPU fails closed and a
preference permits a CPU fallback.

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
