import {
  FolderFileChangeSchema,
  FolderMergePreviewHistorySchema,
  FolderTextDiffSchema,
} from "@outer/gate/contracts/space-folders"
import { TaskFileImagePartSchema } from "@outer/gate/contracts/task-files"
import { Schema } from "effect"

const Paths = Schema.Array(Schema.String)
const FolderVersion = Schema.Struct({
  versionId: Schema.String,
  ordinal: Schema.Number,
})
const FileView = Schema.Struct({
  taskId: Schema.String,
  path: Schema.String,
  source: Schema.Literals(["copy", "origin", "own", "account", "held"]),
  shows: Schema.Literals([
    "working_copy",
    "folder_with_changes",
    "folder",
    "own",
    "account",
  ]),
  version: Schema.optionalKey(FolderVersion),
})
const Read = Schema.Struct({
  ...FileView.fields,
  firstLine: Schema.Number,
  lastLine: Schema.Number,
  text: Schema.String,
  lines: Schema.Number,
})
const Binary = Schema.Struct({
  ...FileView.fields,
  binary: Schema.Literal(true),
  size: Schema.Number,
})
const Image = Schema.Struct({
  ...FileView.fields,
  image: Schema.String,
  size: Schema.Number,
  content: Schema.optionalKey(Schema.Array(TaskFileImagePartSchema)),
})
const List = Schema.Struct({
  ...FileView.fields,
  entries: Schema.Array(
    Schema.Struct({
      path: Schema.String,
      type: Schema.Literals(["file", "directory", "symlink"]),
      size: Schema.optionalKey(Schema.Number),
    }),
  ),
  truncated: Schema.Boolean,
})
const Search = Schema.Struct({
  ...FileView.fields,
  matches: Schema.Array(
    Schema.Struct({
      path: Schema.String,
      line: Schema.Number,
      text: Schema.String,
    }),
  ),
  filesSearched: Schema.Number,
  truncated: Schema.Boolean,
})
const Edit = Schema.Struct({
  taskId: Schema.String,
  path: Schema.String,
  action: Schema.Literals(["write", "edit", "remove"]),
  branch: Schema.Struct({ taskId: Schema.String, folder: Schema.String }),
  checkedOut: Schema.Boolean,
  bytes: Schema.NullOr(Schema.Number),
  replaced: Schema.NullOr(Schema.Number),
})
const Checkout = Schema.Struct({
  taskId: Schema.String,
  place: Schema.String,
  directory: Schema.optionalKey(Schema.String),
  folders: Schema.Array(
    Schema.Struct({
      folder: Schema.String,
      path: Schema.optionalKey(Schema.String),
      made: Schema.Boolean,
      readOnly: Schema.optionalKey(Schema.Literal(true)),
      leftOut: Paths,
      broughtIn: Paths,
    }),
  ),
})
const Sync = Schema.Struct({
  from: Schema.String,
  sameDisk: Schema.Boolean,
  taken: Paths,
  clashes: Paths,
  combined: Schema.optionalKey(Paths),
  version: Schema.optionalKey(Schema.Number),
})
const FetchedCommit = Schema.Struct({
  named: Schema.String,
  revision: Schema.String,
})
const Line = Schema.Struct({
  key: Schema.Literals(["branch", "bookmark"]),
  name: Schema.String,
})
const FetchedFolder = Schema.Struct({
  folder: Schema.String,
  current: Schema.Boolean,
  fetched: Schema.NullOr(FetchedCommit),
  changed: Schema.NullOr(Paths),
  changedCount: Schema.NullOr(Schema.Number),
  refused: Schema.optionalKey(Schema.String),
  failed: Schema.optionalKey(Schema.String),
})
const PullSide = Schema.Literals(["added", "changed", "removed"])
const PulledFolder = Schema.Struct({
  folder: Schema.String,
  current: Schema.Boolean,
  from: FolderVersion,
  to: FolderVersion,
  taken: Paths,
  rowsMerged: Paths,
  linesMerged: Paths,
  alreadyHeld: Paths,
  kept: Paths,
  clashes: Schema.Array(
    Schema.Struct({
      path: Schema.String,
      task: PullSide,
      folder: PullSide,
      rows: Schema.optionalKey(Paths),
      inside: Schema.optionalKey(Paths),
    }),
  ),
  blocked: Paths,
  unreadable: Schema.Array(
    Schema.Struct({ path: Schema.String, reason: Schema.String }),
  ),
  based: Schema.Literals([
    "moved",
    "kept",
    "clashes",
    "own_commits",
    "commits_sit_on_it",
    "failed",
  ]),
  fetched: Schema.optionalKey(FetchedCommit),
  failed: Schema.optionalKey(Schema.String),
  line: Schema.optionalKey(
    Schema.Struct({ ...Line.fields, revision: Schema.NullOr(Schema.String) }),
  ),
  refused: Schema.optionalKey(Schema.NullOr(Schema.String)),
})
const MergeFolder = Schema.Struct({
  folderId: Schema.String,
  folder: Schema.optionalKey(Schema.String),
})
const MergedFolder = Schema.Union([
  Schema.Struct({
    ...MergeFolder.fields,
    outcome: Schema.Literal("merged"),
    paths: Schema.optionalKey(Paths),
    version: Schema.optionalKey(
      Schema.Struct({
        ...FolderVersion.fields,
        folderId: Schema.String,
        line: Schema.optionalKey(Schema.String),
        note: Schema.optionalKey(Schema.String),
        revision: Schema.optionalKey(Schema.String),
        folder: Schema.optionalKey(Schema.String),
        published: Schema.optionalKey(Schema.String),
      }),
    ),
    onto: Schema.optionalKey(
      Schema.Struct({
        folderId: Schema.String,
        folder: Schema.String,
        onto: Schema.String,
        revision: Schema.String,
        paths: Paths,
        whereStarted: Schema.optionalKey(Schema.Boolean),
        said: Schema.optionalKey(Schema.String),
      }),
    ),
    arrived: Schema.Array(
      Schema.Struct({
        folderId: Schema.String,
        versionId: Schema.String,
        folder: Schema.String,
        onto: Schema.String,
        changed: Schema.Boolean,
      }),
    ),
    told: Paths,
    folderWait: Schema.NullOr(Schema.String),
    withoutOptions: Schema.optionalKey(Schema.Literal(true)),
  }),
  Schema.Struct({
    ...MergeFolder.fields,
    outcome: Schema.Literal("waits"),
    reason: Schema.String,
    approval: Schema.Boolean,
    replaces: Schema.Boolean,
    paths: Schema.optionalKey(Paths),
  }),
  Schema.Struct({
    ...MergeFolder.fields,
    outcome: Schema.Literal("conflict"),
    folderVersion: FolderVersion,
    paths: Paths,
  }),
  Schema.Struct({
    ...MergeFolder.fields,
    outcome: Schema.Literal("refused"),
    code: Schema.Literals([
      "not_waiting",
      "not_authorized",
      "unsupported",
      "busy",
      "unpinned",
      "uncommitted_edit",
      "elsewhere",
      "failed",
    ]),
    message: Schema.String,
  }),
  Schema.Struct({
    ...MergeFolder.fields,
    outcome: Schema.Literal("clean"),
    changes: Schema.Array(
      Schema.Struct({
        folderId: Schema.String,
        paths: Paths,
        history: Schema.optionalKey(FolderMergePreviewHistorySchema),
        diff: Schema.optionalKey(
          Schema.Struct({
            changes: Schema.Array(FolderFileChangeSchema),
            textDiffs: Schema.Array(FolderTextDiffSchema),
            truncated: Schema.Boolean,
          }),
        ),
      }),
    ),
  }),
])
const PreviewFolder = Schema.Struct({
  folderId: Schema.String,
  folder: Schema.String,
  files: Schema.Array(
    Schema.Struct({
      path: Schema.String,
      status: Schema.NullOr(FolderFileChangeSchema.fields.status),
      bytesBefore: Schema.NullOr(Schema.Number),
      bytesAfter: Schema.NullOr(Schema.Number),
      diff: Schema.NullOr(Schema.String),
      notShown: Schema.optionalKey(Schema.String),
    }),
  ),
  history: Schema.optionalKey(FolderMergePreviewHistorySchema),
  truncated: Schema.Boolean,
})
const RestoredFolder = Schema.Struct({
  folderId: Schema.String,
  folder: Schema.String,
  paths: Paths,
  saved: Schema.NullOr(Schema.String),
})
const SavedFolder = Schema.Struct({
  folder: Schema.String,
  folderId: Schema.String,
  versionId: Schema.String,
  baseVersionId: Schema.String,
})
const Versions = Schema.Struct({
  taskId: Schema.String,
  versions: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      number: Schema.Number,
      kind: Schema.Literals([
        "saved",
        "turn_end",
        "merge",
        "hand_over",
        "before_restore",
      ]),
      note: Schema.NullOr(Schema.String),
      turn: Schema.NullOr(Schema.Number),
      madeAt: Schema.String,
      folders: Schema.Array(
        Schema.Struct({
          ...SavedFolder.fields,
          filesChanged: Schema.NullOr(Schema.Number),
        }),
      ),
    }),
  ),
})
const Dropped = Schema.Struct({
  taskId: Schema.String,
  dropped: Schema.Array(
    Schema.Struct({
      folderId: Schema.String,
      folder: Schema.String,
      paths: Paths,
      versions: Paths,
    }),
  ),
})
const DroppedLine = Schema.Struct({
  folder: Schema.String,
  line: Line,
  revision: Schema.String,
  approved: Schema.Boolean,
})

export const TaskFilesOutputSchema = Schema.Union([
  Read,
  Binary,
  Image,
  List,
  Search,
  Edit,
  Checkout,
  Sync,
  Schema.Struct({
    taskId: Schema.String,
    folders: Schema.Array(
      Schema.Union([FetchedFolder, PulledFolder, MergedFolder, RestoredFolder]),
    ),
    elsewhere: Schema.optionalKey(Paths),
    preview: Schema.optionalKey(Schema.Literal(true)),
  }),
  Schema.Struct({
    taskId: Schema.String,
    folders: Schema.Array(PreviewFolder),
    elsewhere: Paths,
    preview: Schema.Literal(true),
    file: Schema.NullOr(Schema.String),
  }),
  Schema.Struct({
    taskId: Schema.String,
    version: Schema.String,
    folders: Schema.Array(SavedFolder),
  }),
  Versions,
  Dropped,
  DroppedLine,
])
