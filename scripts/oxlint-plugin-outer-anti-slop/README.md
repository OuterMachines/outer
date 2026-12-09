# Outer anti-slop Oxlint plugin

This is Outer's mandatory repository-wide anti-slop policy. It
vendors the production rules from
`dmmulroy/anti-slop@6d538555cb151d4121ed51a27db81890eacf8ae9`
under its MIT license and adapts them to Outer's Effect service, Layer, Schema,
and boundary ownership conventions.

All sixteen rules are errors in both `.oxlintrc.json` and
`.oxlintrc.anti-slop.json`. Normal `bun run lint` enforces them across the authored
tree. New packages and scripts are covered automatically; there is no package
promotion list.

```sh
bun run lint
bun run lint:anti-slop
bun run lint:anti-slop -- packages/example/src/file.ts
```

`lint:anti-slop:enforced` is a compatibility alias for the same repository-wide
gate. The dedicated command rejects warnings as well as errors. Existing
violations fail the gate; they are not grandfathered or reduced to a diff-only
check. Changed supported files must pass the whole-file check before a change
is considered complete.

Generated outputs, declarations, unsupported formats, local agent directories,
and the vendored rule implementation retain their explicit exclusions. Rule
settings and enforcement outside existing package paths are contract-tested.

## Outer boundary semantics

- External, durable, IPC, provider, and plugin input is decoded with Effect
  Schema before ordinary code uses it.
- `unknown` may remain inside a named raw field or error-cause owner. Ordinary
  service and domain inputs and outputs do not expose it.
- Runtime code yields contextual Effect services. Concrete constructors remain
  in their owner; composition roots import Layers.
- Tests use `@effect/vitest`, test Layers, and injected adapters rather than
  module replacement.
- Exact reflective or host-capability owners are rule options, not disabled
  rules or broad file globs.

The reflection, runtime-`typeof`, and unknown-parameter rules accept an
`allowedFiles` array. Entries are exact repository-relative paths. The service
constructor rule additionally accepts:

- `constructors`: exact import-source/name pairs, with optional exact
  `allowedFiles` for their owners and composition roots.
- `nonConstructors`: exact import-source/name pairs excluded from the
  conservative `make*Service|Repository|Provider` convention.

Canonical three-argument `Reflect.get` and `Reflect.apply` forwarding inside
matching Proxy traps is allowed semantically. Tests receive no blanket
exception; a same-module test may import the constructor it directly owns.
String-literal property keys are treated as protocol/configuration keys rather
than declaration names; the exact authored property name `shape` is also
preserved for schema and protocol models.

Do not add inline disables for this suite. A legitimate exception belongs in a
tested rule semantic or exact owner declaration. A `SAFETY:` comment on an
assertion is necessary evidence, not permission to replace Schema decoding with
a cast.
