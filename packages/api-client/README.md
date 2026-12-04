# Public `outer api` client

`outer api` uses the normal Gateway HTTP API and the canonical stable operation
registry. It runs through the same public executable dispatcher in source,
compiled Gateway releases, and the Gateway executable staged by Desktop.
It does not start a Gateway, import domain services, or use the retired MCP bridge.

## Discovery and invocation

```sh
outer api list
outer api describe users.me.get
outer api describe users.me.defaultSpace.set
outer api invoke users.me.get --connection /absolute/private/client.json
printf '%s' '{"body":{"spaceSlug":"main"}}' |
  outer api invoke users.me.defaultSpace.set \
    --connection /absolute/private/client.json --input - \
    --correlation-id api-default-space
```

`list`, `describe`, and `help` are offline and deterministic. `describe` returns
the canonical request/response binding, OpenAPI parameters, and referenced
component definitions; these are the schema authority. Input is a JSON object
with optional `path`, `query`, `headers`, and `body` fields. Path values are
strings; query values retain the types in `describe` (including numeric limits).
A body is required when its canonical operation requires one. Unknown fields,
missing path parameters, dot segments, invalid query values, and credential or
correlation header overrides are refused before dispatch.

The client implements JSON operations. Non-JSON request bodies and operations
without a JSON response binding are explicitly unavailable. There is no raw
method/path form. `--input JSON` accepts an argument; `--input -` reads exactly
one JSON value from standard input. The input limit is 1 MiB, the response limit
is 16 MiB, and the default command deadline is 30 seconds. `--timeout-ms` accepts
1 through 60000. A timeout does not imply that a mutation did not happen;
inspect the ordinary domain result/receipt using the correlation identity.
The client never automatically retries a request.
`--select /pointer` prints only the part of the answer that JSON pointer names,
where `*` maps over a list (at most 500 items), and `--from N` starts the first
`*` at item N.

## Selected Gateway and protected principal

Connection selection is ordered: `--connection`, `OUTER_PROFILE` (the login
`outer login --profile <name>` saved under
`$XDG_CONFIG_HOME/outer/profiles/<name>/`), `OUTER_CLIENT_CONFIG`,
`$XDG_CONFIG_HOME/outer/client.json`, then `$HOME/.config/outer/client.json`.
`outer login` writes the default `client.json` and its `credential.json` after a
password sign-in at a Gateway on this computer, and `outer logout` signs the
session out and removes both.
These select a file, never a credential in an environment variable. No Gateway
is guessed from a default port, current directory, or ambient admin session.

The connection is decoded by `ApiConnectionSchema` in `@outer/api-client`:

```json
{
  "schemaVersion": "outer.client-connection.v1",
  "gatewayUrl": "https://selected-gateway.example",
  "gatewayContext": {
    "kind": "context_identity",
    "contextIdentityId": "<the selected Gateway's actual context identity>"
  },
  "minimumLocationGeneration": 1,
  "entryComputer": { "computerId": "<the selected computer identity>" },
  "credentialFile": "/absolute/private/existing-principal.json"
}
```

Replace the illustrative identity placeholders with the selected Gateway's
actual admitted identities. Both files must be absolute, canonical paths to
regular files owned by the invoking OS user with no group/other permissions
(for example, mode 0600). Symlinks and files over 256 KiB are refused. An
explicit `--gateway` must normalize to the same origin as the selected profile.
Origins cannot include user information, paths, query strings, or fragments.
Remote origins require HTTPS; HTTP is permitted only for loopback.

Before transmitting a credential the client challenges the Gateway through the
existing signed connectivity handshake. It verifies the pinned Context
Identity, its signing key, challenge freshness, and minimum location generation.
HTTP redirects are refused. Each normal operation must echo its exact
`x-request-id`, and its successful JSON output must pass the canonical Gate
response decoder. The Gateway does not expose a runtime OpenAPI route: catalog
parity is enforced during generation/build and by the contract tests.

`ApiCredentialSchema` decodes a protected handoff of an **existing** principal.
The connection and handoff must agree on origin, Context Identity, and entry
computer. The client has no login, enrollment, token issuer, or private-key export.

| Handoff kind | Existing authority consumed |
| --- | --- |
| `computer_local_owner_session` | A full computer's existing owner session: `token`, `userId`, and nullable `expiresAt`. Valid only at the bound loopback Gateway. |
| `fleet_device` | A paired device's existing computer-local `session` and `token`, plus a fresh signed `proof` for the operation. The device's existing credential custodian produces the proof; its private key stays in platform custody. |
| `managed_workload` | The issuer-bound signed `credential` and narrowed `operationIds`. The client exchanges it through the existing FVE HTTP session exchange immediately before invoking at its issuer. |

All variants also carry `gatewayUrl`, `gatewayContext`, and `entryComputer`.
The handoff file is supplied by the existing principal/credential owner; this
client does not manufacture it from arbitrary application tokens. Treat it as
ephemeral secret material and replace device proofs for subsequent invocations.
Device validation binds the token digest, issuer, grant generation, device key,
HTTP method, path, canonical body digest, operation, approved scope/Space, and
proof lifetime, and verifies the proof signature. Established fleet mutation
aliases remain authoritative; other operations use their exact stable registry
ID, including its case. Query parameters retain the existing FVE scope model;
they are not added to the FVE proof's absolute-path field.

The managed handoff's operation list can only narrow client behavior. Ordinary
FVE session admission, scope checks, approvals, and domain authorities still
decide whether an operation may run.

## Attempt authority

Every Attempt has the Gateway API as the person its Task works for; no Task
needs a grant (owner, 2026-10-15). Admission commits the principal, root Task,
Task, Attempt, Space, place generation, selected Gateway audience and a
bounded expiry. A worker cannot change that commitment; it lasts at most
fifteen minutes, and a restarted Attempt retains its descriptor while another
Attempt needs new admission. A call reaches whatever the person can reach,
in any Space and Task they can see; it may name any root Task, Task or
Attempt, and the Gateway authorizes it exactly as it would the person's own
call (owner, 2026-10-15).

A read runs at once. An operation that changes something is held in the host's
egress until it is approved through the same authorizer as a shell command
that needs a decision, following the Attempt's permission choice: Full access
runs it, Approve for me asks the Space's reviewer and passes to the person
what the reviewer does not approve, and Ask me asks the person. A refusal
reaches the client with its reason, and a call whose client has gone is never
forwarded. Space rules (`.outer/rules/*.md`) are where a Space makes this
stricter; the agent and the reviewer both read them.

The Attempt's PATH starts with the folder that holds its client, so an agent
runs `outer api …`. A harness the Attempt starts as a runtime pack, such as
Codex, Claude Code, OpenCode or Cursor, receives the same `OUTER_API_CLIENT`,
`OUTER_API_PROCESS_CONTEXT` and `OUTER_CLIENT_CONFIG` and the same PATH from
the host, because a plugin may not pass `OUTER_` names itself. A plain command whose program is `outer` and whose first
argument is `api` is on the shell's known-safe list, so the shell check never
asks about it; the change it makes is asked about once, by the egress check
above, which knows the operation and whether it changes anything (owner,
2026-10-15). A command rule still matches it first, so a Space's rules can
make it ask or forbid it. The same call written through `"$OUTER_API_CLIENT"`,
or inside a script that is not plain, asks as a shell command first. The
folder lies outside the workspace a file tool may write unasked, so under Ask
me replacing the client needs a decision of its own.

Some operations are never callable from an Attempt: those that mint or carry
credentials, pair a device or app, or decide authority (answering, approving,
granting or revoking, administering users), and the person-session read of a
Space's permissions. The broker and the Gateway both refuse them.

At launch, the existing FVE managed-workload issuer redeems that descriptor.
The signed credential and exchanged sessions stay in host custody. The child
receives a mode-0600 `managed_workload_handle` file, a mode-0600 connection file,
and the existing cell egress broker's public CA. `OUTER_CLIENT_CONFIG` names the
connection file and `OUTER_API_ATTEMPT_ID` pins the Attempt. These values contain
no user token or signed managed credential. Shell and Code Mode inherit the same
binding and invoke the same compiled `outer api` entrypoint.

The broker also serves the Gateway API route, and only that route, on a Unix
socket in the same private folder, named in the connection file as
`broker.apiSocket`, under the same proxy authorization. The client uses the
socket when it can open it and the broker's loopback port otherwise. A
harness's own command sandbox can then allow exactly that socket instead of a
port. This matters when the place's web access leaves sandboxed commands
without the network; with command network on, a sandboxed command already
reaches the broker. Under `workspace_write` without command network, Codex runs
with its network proxy on, every host refused, and the socket as the one
allowed Unix socket, so a sandboxed command reaches the Gateway API and no
other address. Claude Code's sandbox names the socket in
`network.allowUnixSockets` in either case; that setting is macOS only, and on
Linux Claude Code's sandbox refuses every Unix socket. Outer's own
`workspace_write` command sandbox, which Pi, OpenCode and Cursor use, allows
Unix sockets, so the client reaches the socket there too.

The client authenticates the Gateway through that broker, then sends a bounded
placeholder. The broker checks the current selected audience and exact Attempt
before exchanging the protected credential through FVE and forwarding over the
existing host HTTP egress path. Ambient execution uses cooperative mediation;
local isolated execution restricts network access to the broker. A selected host
that cannot project the route starts the Attempt without it. Missing, copied, expired,
or substituted handles never fall back to a user session or a direct host URL.
The product-bundled `outer-api` plugin contributes one prepared Skill and names
the `outer.api-client` Runtime Pack requirement. It contributes no tool, MCP
server, callable, credential, API schema, or permission. Every Attempt gets the
Skill. The committed
Skill manifest pins the prepared source and the Attempt pins its Runtime Pack
requirement plan, resolution, and executable grants.

`OUTER_API_CLIENT` names the host-projected executable. Use
`"$OUTER_API_CLIENT" api list`, `describe`, or `invoke` through the admitted
shell surface. The Runtime Pack acquires the exact compiled Gateway executable
from its verified release manifest, checks its digest, and retains it in the
existing content store. It performs no download, PATH search, or checkout
lookup. Source development needs an explicitly configured compiled release
root; a missing release refuses provision. Restart redeems the committed
generation, while later eligible Attempts may select a newer prepared Skill
and release. Missing or substituted Skill, grant, or executable bytes refuse
before execution. Disabling or removing the Skill leaves normal user, SDK,
and trusted-plugin Gateway clients available.

The Gateway checks the stable operation ID against its method and path and the
never-callable floor, then rechecks current Attempt state, place,
principal, and deny-only space restrictions.
Requests cannot substitute user, root Task, Task, Invocation, or Attempt identities.
Cancellation, terminal state, recovery, expired leases, changed policy, and
changed place generations refuse further use before dispatch.
Normal domain authorization, approval, and effect-once owners remain in charge.

Existing API and effect receipts carry the grant digest, principal, root Task, Task,
Invocation, Attempt, stable operation, input/effect digest, interaction, and
correlation identities. Individual HTTP exchanges retain independent egress
receipt identities beneath the Invocation. Replaying a normal effect-once receipt
preserves its original API attribution. No additional token table, mutation
ledger, callback endpoint, or callable manifest is introduced.

## Machine output

Each command writes one complete JSON document to stdout, including errors.
Success contains `schemaVersion: "outer.api-client.v1"` and `ok: true`.
Invocation adds `operationId`, `correlationId`, `inventoryDigest`, HTTP `status`,
and decoded `data`. Failures contain `ok: false` and a typed `error` with a
bounded diagnostic, optional status, safe refusal code, and available operation
and correlation identities. Credentials and remote error bodies are not copied
into diagnostics. Normal operation output remains the normal API projection.

| Exit | Meaning |
| --- | --- |
| 0 | Success |
| 2 | Invalid command, connection configuration, or input |
| 3 | Missing/invalid protected principal or authentication refusal |
| 4 | Operation unavailable |
| 5 | Gateway identity, inventory, output schema, or correlation mismatch |
| 6 | Ordinary domain refusal |
| 7 | Transport failure, deadline, or response size limit |

## Generation and acceptance

Run `bun run generate:sdk` after canonical Gate/OpenAPI changes. It regenerates
the SDK and client inventory, then builds the client. The inventory is derived
from `packages/distro/src/gateway/http/openapi.json` and validated against `GATEWAY_API_OPERATIONS`;
there are no hand-maintained operation request schemas. Both the client build
and root generated-artifact guard run `check:generated` and fail on stale bytes.
Regenerating unchanged inputs produces identical inventory bytes.

The owning Vitest suites cover generation drift, input/configuration bounds,
existing device proof validation, real Gateway owner and managed-principal
journeys, response/correlation refusals, and source/compiled command parity.
The compiled parity suite bundles the complete public runtime entrypoint and
executes it from a temporary directory with an empty place. Desktop
stages that same compiled Gateway; it has no separate API client implementation.

The device test vector uses public golden test keys and an expired fixture
session created by the existing FVE session authority. It contains no production
credential or private key.
