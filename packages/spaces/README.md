# `@outer/spaces`

Effect schemas and types for a Space's runtime definition and selection
policy, used by the Outer runtime.

A Space's rules are one JSON file, `.outer/space.json`, in the Space's
versioned folder, with the Space's instructions in `.outer/instructions.md`
beside it. Outer reads the rules file with the Effect schema `SpaceRulesSchema`
in `@outer/gate/contracts/space-rules`, not with this package.

## The rules file

```json
{
  "name": "Research Notes",
  "description": "Reading notes and summaries.",
  "plugins": [{ "id": "github" }],
  "folderInstructions": { "maxBytes": 65536 }
}
```

Only `name` is required. A list the file leaves out, such as `plugins`,
`mcpServers` or `permissions`, reads as empty.

## JSON Schema

The JSON Schema for `.outer/space.json` is generated from `SpaceRulesSchema`
and kept in the repository at
[`packages/sdk/schemas/space.schema.json`](https://github.com/OuterMachines/outer/blob/main/packages/sdk/schemas/space.schema.json).
`@outer/sdk` exports it as `@outer/sdk/space.schema.json`, and
`bun run generate:sdk` writes it again.

## Scaffolding

Create a Space folder from the repository root:

```sh
bun run create:space -- --out ../research-notes --display-name "Research Notes"
```

The script writes `.outer/space.json` with the Space's `name` and
`description`, and `.outer/instructions.md` with the name as a heading and the
description below it. It takes these flags:

| Flag | Meaning |
| --- | --- |
| `--out <folder>` | Where to write. The folder can also be the first argument. |
| `--slug <slug>` | Letters, digits, `-` and `_`, starting with a letter or digit, at most 64 characters. Defaults to the folder's last name. |
| `--display-name <name>` | The Space's `name`. Defaults to the slug with each word capitalized. |
| `--description <text>` | The Space's `description`. |
| `--force` | Write into a folder that is not empty. Without it the script refuses. |

## Exports

- Schemas: `SpaceRuntimeDefinitionSchema`,
  `SpaceRuntimeAccessRootDefinitionSchema`,
  `SpaceRuntimeModelDescriptorSchema` and `SpaceSelectionPolicySchema`.
- Types: `SpaceRuntimeDefinition`, `SpaceRuntimeAccessRootDefinition`,
  `SpaceRuntimeModelDescriptor`, `SpaceSelectionPolicy`,
  `SpaceWorkspaceDefinition`, `SpaceWorkspaceMode`, `SpaceSkillReference`,
  `SpaceMcpServerReference`, `SpacePermissionDeclaration` and
  `SpaceRetentionPolicy`.

The package is used from a checkout of the repository, a Bun workspace.

## Related packages

- `@outer/gate/contracts/space-rules` owns the rules file schema.
- `@outer/sdk` ships the generated JSON Schema.
- `@outer/authoring` holds the `create:space` script and owns plugin and
  provider authoring.
