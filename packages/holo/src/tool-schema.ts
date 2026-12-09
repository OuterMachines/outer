import { Schema } from "effect"

export const FILES_TOOL = "files"

const FILES_ACTIONS = [
  "read",
  "list",
  "search",
  "write",
  "edit",
  "remove",
  "checkout",
  "sync",
  "pull",
  "fetch",
  "merge",
  "restore",
  "save",
  "versions",
  "drop",
] as const

const VERSION_NAME = /^v[1-9][0-9]{0,8}$/u

const FilesInputSchema = Schema.Struct({
  action: Schema.Literals(FILES_ACTIONS),
  path: Schema.optional(Schema.String),
  paths: Schema.optional(Schema.Array(Schema.String)),
  to: Schema.optional(Schema.String),
  note: Schema.optional(Schema.String),
  version: Schema.optional(Schema.String),
  branch: Schema.optional(Schema.String),
  origin: Schema.optional(Schema.Boolean),
  folders: Schema.optional(
    Schema.Union([Schema.Literal("all"), Schema.Array(Schema.String)]),
  ),
  leaveOut: Schema.optional(Schema.Array(Schema.String)),
  pattern: Schema.optional(Schema.String),
  glob: Schema.optional(Schema.String),
  offset: Schema.optional(Schema.Int),
  limit: Schema.optional(Schema.Int),
  preview: Schema.optional(Schema.Boolean),
  resolve: Schema.optional(
    Schema.Record(Schema.String, Schema.Literals(["branch", "folder"])),
  ),
  text: Schema.optional(Schema.String),
  old: Schema.optional(Schema.String),
  new: Schema.optional(Schema.String),
  all: Schema.optional(Schema.Boolean),
  options: Schema.optional(Schema.Record(Schema.String, Schema.String)),
})

export type FilesInput = typeof FilesInputSchema.Type

export const decodeFilesInput = Schema.decodeUnknownEffect(FilesInputSchema)

export const versionNumber = (name: string | undefined) =>
  name !== undefined && VERSION_NAME.test(name) ? Number(name.slice(1)) : null

const property = (type: string, description: string) => ({ type, description })

const FILES_TOOL_DESCRIPTION = [
  "Your files, on your own branch of this repository. Nothing you change reaches the person's folder until you merge, and their uncommitted edits stay theirs.",
  "read, list and search show the repository as it is now with your changes over it. write, edit and remove change your branch. checkout gives you a working copy to run commands in; what you change there is your branch too.",
  "sync records what commands changed in your checkout. pull brings your branch up to the repository's latest state. fetch brings another branch's changes into yours. merge lands your changes (preview: true first shows what would land). save keeps a version, versions lists them, restore takes your branch back to one and can itself be undone. drop deletes your branch for good.",
].join(" ")

export const filesToolDefinition = {
  name: FILES_TOOL,
  description: FILES_TOOL_DESCRIPTION,
  inputSchema: {
    type: "object",
    properties: {
      action: {
        type: "string",
        enum: [...FILES_ACTIONS],
        description: "What to do.",
      },
      path: property(
        "string",
        "read, list, search, write, edit and remove: the file or folder, relative to the repository's root. list and search take the whole repository when omitted.",
      ),
      paths: {
        type: "array",
        items: { type: "string" },
        description:
          "merge: only these files and folders land; the rest stays on your branch. restore: only these go back.",
      },
      to: property(
        "string",
        'restore: "base", the repository as your branch started from it or last pulled it, or one of your versions such as "v3".',
      ),
      note: property("string", "save: a few words on what this version holds."),
      version: property(
        "string",
        'checkout and fetch with branch: that branch\'s version to start from or bring in, such as "v2".',
      ),
      branch: property(
        "string",
        "checkout: another branch to start yours from, so your files begin as its unmerged work, and your merge goes back into it. fetch: the branch whose changes to bring in. versions: another branch whose versions to list.",
      ),
      origin: property(
        "boolean",
        "read, list and search: true looks at the repository alone, without your changes.",
      ),
      folders: {
        type: "array",
        items: { type: "string" },
        description:
          'checkout: the folders to check out, such as ["packages/web"]; every folder when omitted. A later checkout brings more and never removes any.',
      },
      leaveOut: {
        type: "array",
        items: { type: "string" },
        description: "checkout: folders to leave out.",
      },
      pattern: property(
        "string",
        "search: a regular expression matched against each line.",
      ),
      glob: property(
        "string",
        'list and search: only paths matching this pattern, such as "*.ts" or "src/**/*.md".',
      ),
      offset: property("integer", "read: the first line, from 1."),
      limit: property("integer", "read: how many lines, up to 2000."),
      preview: property(
        "boolean",
        "merge: true lands nothing and shows each file that would land, with its diff.",
      ),
      resolve: {
        type: "object",
        description:
          'merge, pull and fetch: settle clashing paths, {"<path>": "branch"} to keep your branch\'s file or {"<path>": "folder"} to keep the other side\'s.',
      },
      text: property("string", "write: the file's whole new text."),
      old: property(
        "string",
        "edit: the exact text to replace, matching once unless all is true.",
      ),
      new: property("string", "edit: the text to put in its place."),
      all: property("boolean", "edit: true replaces every match."),
      options: {
        type: "object",
        description:
          'checkout: {"line": <name>} starts from that Git branch or Jujutsu bookmark, and your merge goes back there. merge: {"message": <text>} is the commit message; {"to": "head"} lands on the repository\'s checked-out line instead of where your branch started; {"line": <name>} lands on that Git branch or bookmark and leaves the folder as it is.',
      },
    },
    required: ["action"],
    additionalProperties: false,
  },
} as const
