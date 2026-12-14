# `@outer/sdk`

JavaScript and TypeScript client for the Outer product runtime, plus app and
local-server entrypoints for integrations.

The package is not published to a registry. Use it from a checkout of the
repository, where it is a Bun workspace package.

## Quick Start

```ts
import { OuterClient } from "@outer/sdk"

export async function gatewayHealth(authToken: string) {
  const client = OuterClient.make({
    baseUrl: "http://127.0.0.1:4040",
    authToken,
  })
  const health = await client.gateway.transport.get({ url: "/gateway/health" })
  await client.dispose()
  return health.data
}
```

`OuterClient.make()` returns the authenticated core Outer surface:

- `client.gateway.transport` for plain HTTP requests to Gateway paths
- `client.runtime` for the managed runtime socket and its subscriptions
- `client.assistant` for follow-up turns to a Task and the runtime event stream
- `client.spaces`, `client.space("main")`, `client.subscribe(...)`, and `client.dispose()`
- `client.space("main").promptContext()` and `client.space("main").prompt.submit(...)` for SDK-owned space prompt ergonomics
- `client.volumes` for [owner storage administration](#space-resources-and-owner-storage)
- `client.runtime.subscribeSpace(...)` for the runtime events of one Space

Paired apps use `OuterApp.make()` with a caller-owned device key, proof signer,
and durable credential store. A person makes a one-time code with Connect a
device on a computer they are signed into, and the app passes it to
`app.pair({ code })`. The answer admits the app at once and carries its signed
grant, the Context's roster, and a trust presentation that names the Context,
the issuing computer, and a fingerprint. The SDK keeps them in `store` before
`pair` returns. For later requests the SDK signs a device proof and exchanges
the grant for a computer-local session at the computer it contacts.

```ts
import { OuterApp, type OuterAppMakeConfig } from "@outer/sdk/apps"

export function makeNotesApp(
  device: Required<Pick<OuterAppMakeConfig,
    "gateway" | "devicePublicKey" | "signProofBytes" | "store"
  >>,
) {
  return OuterApp.make({
    ...device,
    app: { id: "com.example.notes", name: "Notes App" },
    scopes: ["intent.submit", "task.read", "task.observe"],
    entryPolicy: { schemaVersion: "fleet-entry-policy.v1", kind: "auto" },
  })
}

export async function pairNotesApp(app: OuterApp, code: string) {
  const credential = await app.pair({ code })
  return credential.fleet?.trust.fingerprint
}
```

The host supplies these four dependencies. `devicePublicKey` identifies its
Ed25519 key; `signProofBytes` signs the SDK's exact bytes without exposing the
private key; `store` durably retains the returned credential. `pair` also
takes an optional `signal`.

`app.intake.submit(input)` sends a turn or an answer to a question and returns
an `AppIntakeResult`. For a turn it says whether a Task was created or steered,
with its `taskId`, `rootId`, and `spaceId`; for an answer it names the request
and the Task that asked.

Managed workloads receive an issuer-bound credential from their launcher and
exchange it only at that issuer. They do not use device pairing or inherit
portable device authority. See the [Fleet client protocol](https://outer.computer/reference/fleet/)
for pairing, session exchange, route classifications, frontiers, and refusal
handling.

## Space resources and owner storage

Use `client.space(slug).resources()` for current Space bindings. A binding's
alias, actions and grant revision belong to that Space. A second Space may
use a different alias and narrower rights for the same Folder.

```ts
import type { OuterClient } from "@outer/sdk"

export async function proposePublishingInput(client: OuterClient, folderId: string) {
  const publishing = client.space("publishing")
  publishing.attach(folderId, { as: "ready", access: "read" })
  return publishing.plan()
}
```

Review the returned changes before passing that same plan to
`publishing.deploy(reviewedPlan)`. Refresh the plan if its input revision
changed. A writable binding can stage changes. The additional `merge: true`
right admits a Versioned Folder merge. A Volume uses `publish: true` for
conditional publication. Use `readResource(binding, path)` for a bounded read
or `readResourceChunks(binding, path)` to iterate bytes pinned to the first
page's revision. A grant or revision change can interrupt a read.

Use `client.space(slug).inventory()` to list this Space's Folder bindings
and descriptors. This includes Volumes. The listing does not probe storage
hosts, so each Folder's live availability is unknown. Reading and changing
files require current access.

For an edit to an existing binding in `.outer/space.json`, call
`space.planResourceFile({ before, after, revision })` on the same Space
client, where `space = client.space(slug)`. Pass the committed and proposed text and the current revision from
`space.resources()`. Review the resulting changes before `space.deploy(plan)`.
The browser editor, builder and file review use the same permission checks.

Use `space.authorTemplate({ folders, workflows })` to describe a portable
workflow or `space.exportTemplate()` to export installed definitions. On the
receiving Space, pass the template and a map from aliases to the recipient's
own Folder IDs to `planTemplate`. Here the recipient chooses a Folder for `ready`.

```ts
const publishing = client.space("publishing")
const review = await publishing.planTemplate(
  template,
  new Map([["ready", recipientFolderId]]),
)
if (review.templateReview) {
  const { unresolvedFolders, workflows } = review.templateReview
  console.log(unresolvedFolders, workflows)
}
```

Check unresolved aliases and each workflow's status and missing requirements.
Only deploy after reviewing the proposed changes. A command or Runtime Pack
marked `check_on_run` must be available on the selected Place when the
program starts. The recipient needs its own grants. Replacing a required
Folder under the same alias can require a new review.

The signed-in owner manages storage with `client.volumes`. Task bindings grant
no storage administration rights. `list()` returns the current inventory.
`register({ folderId, displayName })` creates a Volume and
`describe(folderId)` returns its writer, generation and locations. A Volume ID
starts with `volume:` followed by 16 to 80 lowercase letters, digits or hyphens.

To prepare a replica, call `replicate({ folderId, generation, operationId,
destination })`. Connect the owner client to the destination, then call
`advance` with the same generation and operation ID until the replica is ready. Call
`move` there to transfer the writer, or `abort` on the original writer to cancel.
Refresh the description if the generation changes.
Operation IDs and upload commit IDs use `sha256:` followed by 64 lowercase
hex digits. Keep each ID with its original request for recovery.

For large owner uploads, `client.volumes.uploads.begin` takes the Folder ID,
generation, commit ID, path, expected revision and a chunk manifest.
Use `expected: null` to require a new path. Send each 256 KiB chunk with
`put` as indexed Base64 data, including the proof for a tree manifest.
The final chunk can be shorter. Use `progress` to resume missing chunks,
`accept` to verify custody, then `commit` to publish. If the reply is lost,
check `getCommit({ folderId, commitId })` before retrying. Treat a conflict as
a review decision. The existing published bytes remain intact.

In Code Mode, `const page = await tools.volumes.list()` gives the Task's readable
Volume aliases in `page.aliases`.
When `page.nextCursor` is present, pass `{ cursor: page.nextCursor }` for the next page.
The optional `limit` ranges from 1 to 64 and defaults to 32.
Use `await tools.volumes.describe({ alias: "exports" })` to inspect the writer,
generation and verified replicas. Replicas still copying are omitted. Changes
to hosting require the signed-in owner.

Inside Code Mode, use the current `tools.files` functions with the Space alias
and relative path. List operations with
`await tools.search({ namespace: "files" })` and inspect the signature with
`await tools.search.describe({ path: "tools.files.stage" })`.

## Package Boundary

`@outer/sdk` is the client SDK: gateway clients, runtime sockets,
`OuterClient`, `OuterApp`, and app-facing transport types. Plugin authoring
lives in `@outer/authoring`.

## Naming

The client SDK uses these names consistently:

- `Client` is a concrete owner of transport, authentication, and lifecycle.
  `OuterClient` is the user/runtime client; `OuterApp` is the paired-app
  client for devices and managed workloads.
- `Surface` is the shared capability shape implemented behind those clients.
  `OuterSurface` itself is internal plumbing, not a package-root export.
- `Resource` is a scoped handle returned by a client, often with state or a
  lifecycle. Examples: `OuterPromptContextResource` and `OuterSpaceResource`.
- `Input` names outbound SDK method parameters authored by a consumer.
  Example: `OuterSpacePromptSubmitInput`.
- `Request` is reserved for inbound SDK requests or gate ABI shapes, such as
  `OuterAppPairRequest`.

## Runtime Events

`client.runtime.subscribeSpace()` watches one Space on the runtime socket and
calls the listener with each runtime event for it. The function it returns
stops the subscription. `client.subscribe()` receives every runtime event.

```ts
import type { OuterClient } from "@outer/sdk"

export function logSpaceEvents(client: OuterClient) {
  return client.runtime.subscribeSpace("main", (event) => {
    console.log(event.type, event.threadId)
  })
}
```

## Prompts and Follow-ups

Prompt and command submissions return an accepted handle with the Task's
`taskId`. A new prompt goes to a Space through `space(slug).prompt.submit()`,
which takes the Space's id in `spaceRef`. A follow-up goes to an existing Task
through `client.assistant.turns.submit()`, with that Task's id as
`target.threadId`:

```ts
import type { OuterClient } from "@outer/sdk"

export async function askThenFollowUp(client: OuterClient, spaceId: string) {
  const accepted = await client.space("main").prompt.submit({
    spaceRef: { kind: "space", spaceId },
    text: "Summarize the current note.",
  })
  await client.assistant.turns.submit({
    target: { threadId: accepted.taskId },
    message: { role: "user", content: "Keep it to three lines." },
  })
  return accepted.taskId
}
```

The durable conversation identity is the root Task thread. Runtime event fields that
still mention native provider or transcript sessions are telemetry, not SDK
conversation handles.

## Local Server Helpers

The gate entrypoint exports helpers for local development and integration
testing. `createOuter()` starts `command` with `args` as a Gateway process,
passes it `OUTER_GATEWAY_HOST` and `OUTER_GATEWAY_PORT`, waits until
`/gateway/ready` answers, and returns a client for it. `server.close()` stops
the process.

```ts
import { createOuter } from "@outer/sdk/gate"

export async function checkLocalGateway(command: string, args: string[]) {
  const { client, server } = await createOuter({ command, args, port: 4041 })
  try {
    return await client.gateway.transport.get({ url: "/gateway/health" })
  } finally {
    await server.close()
  }
}
```

## Public Entrypoints

| Entrypoint | Contents |
| --- | --- |
| `@outer/sdk` | `OuterClient`, `OuterApp`, shared client SDK surface types, and app types. |
| `@outer/sdk/gate` | Gate client/server/transport exports plus `createOuter()` for local integration tests. |
| `@outer/sdk/gate/client` | `OuterClient`, `createOuterGatewayClient()` (a transport client for Gateway paths), `createOuterGatewayFetch()`, `createOuterRuntimeSocketClient()`, and runtime socket helpers. |
| `@outer/sdk/gate/server` | `createOuterServer()` and its options for running a Gateway process. |
| `@outer/sdk/gate/transport` | Runtime RPC and app socket message schemas and frame types. |
| `@outer/sdk/apps` | `OuterApp`, Fleet pairing, session, and endpoint helpers, intake results, entry policy, fleet frontier and seat schemas, and app types. |
| `@outer/sdk/apps/substrate` | Node/Bun-only `makeSubstrateGatewayPointer()`, which finds the local Gateway from its substrate pointer; absent from browser and React Native graphs. |
| `@outer/sdk/react` | `useOuter()` for pairing state and `useOuterResource()` for SDK live resources, on top of `@outer/sdk/apps`. |
| `@outer/sdk/space.schema.json` | JSON Schema for a Space's `.outer/space.json` rules. |

## Source Of Truth

- REST API shape comes from the Gateway's
  `packages/distro/src/gateway/http/openapi.json`.
- The generated HTTP transport (the hey-api fetch client, with no
  per-operation methods) lives under `src/gate/gen/`.
- The Gate framework lives in [`packages/gate`](../gate).
- The Spaces DSL lives in `packages/spaces`.
- The default product graph is assembled in `packages/distro`.
- The [API reference](https://outer.computer/api-reference/) is generated from
  that OpenAPI document, and the [SDK reference](https://outer.computer/sdk/)
  from this package's exports and sources.

## Related Packages

- `packages/sdk/src/apps` provides the local Apps SDK.
- `packages/sdk/src/react` provides React hooks for the local Apps SDK.
- `packages/spaces` provides the SDK for programmable space modules.
- `packages/gate` provides the framework that Distro uses to expose routes,
  sockets, and runtime services.
- `packages/distro` provides the default Outer product runtime.
