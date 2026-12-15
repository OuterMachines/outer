# Store and wire compatibility

Paths and commands are relative to the repository root. Check the store,
Journal, app, peer and lead contracts separately. Regenerate the affected
artifacts, run `bun run check:generated-artifacts` (including
`check:lead-boundary` and both wire checks), and exercise both ends with
the actual builds. Follow the [verification skill](../../docs/verification/SKILL.md)
and [feature map](../../docs/verification/features/README.md).

A landing or merge with contract changes records them with
`bun run contract:step`, then regenerates the peer and lead baselines with
`bun run contract:peer-baseline` and `bun run contract:lead-baseline`. For a
conflict in `contract-revisions.ts` or `journal-contracts.json`, take one
side and run the step again. Never run `bun run contract:seal`; it belongs to
`bun run release:cut`.

## Product store

The runtime installs and validates the generated roster under
`packages/distro/src/database/current-schema/`. After changing a Drizzle
table or a trigger declared beside it, run
`bun run --cwd packages/distro generate:current-schema-roster`.

Once `bun run release:cut` seals the store, this generator also creates a
drizzle-kit migration and restores declared triggers lost in table rebuilds.
Answer rename prompts in a terminal. Never edit a sealed migration.

- Write data moves in the migration's `data.ts` using Drizzle and Effect.
  Declare the tables there as they existed when the migration was generated.
  Register the step and the Task JSON columns it rewrites in `data-steps.ts`.
- After a seal, breaking a Task JSON column's schema requires a data step.
  With no layout change, create the migration using
  `bun run --cwd packages/distro generate:current-schema-roster -- --data --name <name>`.

## Journal and fleet facts

The contract check covers Journal values and entry bodies, the fleet fact
envelope and every fact payload. The seal protects stored data. The peer
baseline also protects fleet facts and signed bodies within Journal values.

- Change a Journal kind by adding a version and a rule from its previous
  version in `packages/distro/src/journal/journal-rules.ts`. Use message
  `journal:<kind>.v<N>`, direction `request`. Never retire the kind. Upgrade
  stored entries on read and leave the original entries intact.
- Treat versions recorded by `bun run contract:step` in
  `packages/gate/src/contracts/journal-contracts.json` as fixed even before
  a release seal. A build from main may have written them to a paired
  computer. Only for a version that never left its branch, use
  `bun run --cwd packages/distro step:contract-revision -- --rerecord journal:<kind>.v<N>`.
- Use `journalReadableRecordSchemaVersions` in queries or triggers that name
  versions. Update its version argument when the kind advances.
- Fleet facts and their envelope have no translation rules. Move
  `PEER_PROTOCOL_OLDEST` in the same commit for anything an older computer
  cannot read, including a new record family or version. At the same oldest
  version the check rejects families and versions missing from main's peer
  baseline. The same restriction applies inside signed Journal bodies.
  An older computer holds an unknown fact and all later facts on that stream,
  logs the family once and continues other streams. Advancing the oldest
  version cannot waive the sealed check for reading the build's own store.

## Lead and pairing

Start in `packages/distro/src/lead/`. Use fresh disposable roots to exercise
pairing and preserve existing stores. A fresh pair proves nothing about
upgrading a pre-lead store. Ordinary hosted computers run full Gateways.
Treat lightweight hosted leads and sharing a Space across people's own
Gateways as separate follow-ups.

- Each owner has one lead. It orders records and guarded object writes in a
  feed. Check the term and expected object version on guarded writes.
  Preserve offline records until the lead accepts or sets them aside.
- Followers resume from a revision and chain or catch up from a snapshot.
  A connection alone cannot prove a copy is current.
- Separate lead selection, Task ownership and execution location. The Task
  holder claims work through the lead, carries resume state and can release
  a quiet Task. A place supplies the execution environment.
- Route member services through lead channels. Check membership and owner
  scope on every request, including content reads. Preserve historical
  signatures when membership changes.

### Lead wire

`packages/gate/src/contracts/lead-wire.ts` lists verbs and replies, socket
frames, the channel invite, peer hello and shared constants. Use
`check:lead-contract` against `packages/gate/src/contracts/lead-baseline.json`.

- Adding or removing an optional field outside `LEAD_SIGNED_BODIES` is free.
  Other verb changes require a `LEAD_CONNECTION_RULES` rule at a
  `LEAD_PROTOCOL` higher than every landing with the old form. The check
  translates both ways.
- For frame, channel message or constant changes, or when no rule translates
  a change, move `LEAD_PROTOCOL_OLDEST` past the affected landings.
- Generate the baseline only with `bun run contract:lead-baseline`. It adds
  changed forms to the parent commit's file as a new landing. At a merge
  commit or during a merge it starts fresh from the current tree.

## Peer wire

### Decode and register messages

Register every peer message in `PEER_WIRE_SCHEMAS`. Decode on arrival using
`decodePeerMessage` in `packages/gate/src/contracts/peer-wire.ts` or decode
exactly where a message is kept as received. Register new calls in
`PEER_CALL_KINDS`. Distinguish authenticated 404 `call_not_found` from an
unreachable computer.

- Decode `peerWireKeptExact` messages exactly. These include messages signed
  at the root, fleet fact envelopes, tree edits, `journal-command.outcome`,
  the compact computer proof token and each relayed Journal command's payload,
  answer, authority and result. Add new kinds and schemas to
  `JOURNAL_COMMAND_KIND_SCHEMAS`.
- Other messages tolerate unknown fields outside `SIGNED_CONTRACT_BODY` and
  `KEPT_EXACT_CONTRACT_BODY`. Mark values the receiver stores, hashes or
  forwards, including frontiers, content objects, trust facts, carried Task
  copies, place copies and captures, create calls and Task declarations.
  Apply marks before schema checks, even for messages kept at the root.
- Marking one union member makes the whole union exact because a pointer
  identifies a path. Split out a separate message for an exact member of
  an otherwise tolerant union. For example, `place-copy.request` has an
  exact action and tolerant envelope for copy changes and holds. Other
  actions, including `call`, use tolerant `place.request`.
- An unknown field within an exact body of a `.request` or a Journal command
  payload can receive 422 `fields_not_understood`. Name the computer to update.
  This permits an older computer to refuse a new optional field while other
  messages continue. Removing that field, changing a signed body or adding
  a field to an exact answer still requires a protocol change.

### Choose a protocol change

Preserve `TOLERANT_PEER_PROTOCOL` at its introduction. A new required field,
a new answer to an existing call or any change allowing a sender to produce
a value the receiver rejects requires a protocol move. Never reuse a landed
version for a change or move the newest version backward.

- Drop unknown fields only when ignoring them preserves the operation's
  meaning, including on older place hosts. Otherwise use an exact request
  body, a new call kind or the must-understand mechanism below.
- For a translatable change keep `PEER_PROTOCOL_OLDEST` and raise
  `PEER_PROTOCOL_VERSION` to a new literal. Add a `PEER_CONTRACT_RULES` rule
  there. To stop speaking older versions set both bounds to the new number
  as literals. Remove gates at or below the oldest supported version and
  rules and entries outside the supported range.
- Build requests inside `atAgreedPeerProtocol` using only its agreed version.
  A 426 naming a shared version triggers one retry rebuilt at that version.
  Use `peerHeard` for reachability since startup.

### Fields the receiver must understand

For an eligible `askComputer` request listed in `PEER_ASKED_REPLIES`, add a
`PEER_MUST_UNDERSTAND` entry naming the field at a new `PEER_PROTOCOL_VERSION`.
Below that agreed version use `withheld: "field"` to omit the field only when
its absence is safe, or `withheld: "unit"` to withhold the entire unit and
explain why. Handle `notUnderstood` in the caller and tell the person what
didn't go, why and which computer to update.

Never strip fields from signed data. Withhold the unit when needed. Do not
gate fields older senders already send or messages kept whole.

### Translation rules

The newer computer translates outgoing messages down to the agreed version
and incoming messages up to its own. Point to a field in the older shape,
never the root. Fit each rule to the newest landing that spoke its number.
Revert with a new number and a rule back. Leave shipped rules intact.

| Rule | Behavior |
| --- | --- |
| Rename | Move the field to `to`. |
| Add | Supply a required field absent from older builds. |
| Remove | Drop a field missing in the newer shape and restore it going down. |
| Default | For a field both shapes have, fill an absent value only toward the side that requires it (`requiredBy: "newer"` or `"older"`). |
| Literals | Map literals one to one. Never map a literal still present in the newer shape. |
| Transform | Rewrite a present value in both directions. Leave absent values absent. |

Add, remove and default apply to every union member holding the field.
Literals may rename a discriminator. Avoid renames or transforms at pointers
shared by multiple members. Use default for requiredness changes alone.
Never touch signed or kept-exact bodies, retire messages or translate
`PEER_SENT_UNTRANSLATED` messages. All rules on one message must compile together.

The check translates older landing shapes up and the current shape down and
compares what each side receives, including catch-alls. It rejects ineffective
rules, hidden subtree changes, dropped fields either side reads and uncovered
changes. Rule values must satisfy the receiving type, literals, length, pattern,
range, count and the current decoder where the pointer exists. The check assumes
transform functions produce the opposite shape with unchanged requiredness.
Exercise those functions between the two builds.

### Limits of the check

- Reordering fields, `required`, literals or peer union members changes digests
  and needs recording even when compatible. App union order is significant.
- Review custom filters, transformation getters, record key constraints,
  `uniqueItems` and regexes without `u` manually. Effect 4.1 omits those
  patterns, including for rule-value checks. For fleet facts these changes
  may appear only as “contract changed” and require a protocol move.
- An answer variant matching a request kind added in the same change can
  escape detection. Give new answers to existing calls literals unused by
  request kinds. Check the meaning of ignored optional fields manually.

### Record each peer landing

Run `bun run contract:peer-baseline` on every commit changing a peer shape,
even a compatible change, or moving `PEER_PROTOCOL_VERSION`. Never hand-edit
`packages/gate/src/contracts/peer-baseline.json`. Resolve conflicts by
regenerating on the rebased tree, in commit order.

- The peer baseline is independent of the app seal. At a given
  `PEER_PROTOCOL_OLDEST` it preserves every landed form of wire messages,
  fleet fact payloads and signed Journal bodies by digest. Each landing
  records its protocol version. Rules and must-understand entries only cover
  landings below their number.
- Generate each commit from its first parent. The command reads `HEAD` for a
  dirty tree or `HEAD^` for a clean checkout. `OUTER_PEER_BASELINE_BASE_REF`
  can specify a full commit SHA present in the clone. It adds changed forms
  as one landing, empty if only the version moved.
- Raising the oldest version retains and renumbers landings at or above it
  from zero. With none left or no parent file, start at landing zero.
- The check compares against the forms current at every landing and requires
  the exact generated file. Main CI checks every pushed first-parent commit
  against its parent except changes confined to documents and workflows.
  Intermediate forms in landed commits count even if later removed.
