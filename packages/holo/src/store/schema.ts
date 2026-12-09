import {
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
} from "drizzle-orm/sqlite-core"

export type RepositoryKind = string

export type Start =
  | { readonly kind: "head" }
  | { readonly kind: "line"; readonly name: string }
  | {
      readonly kind: "branch"
      readonly branch: string
      readonly saved: number | null
    }

export type Onto =
  | { readonly kind: "head" }
  | { readonly kind: "line"; readonly name: string }
  | { readonly kind: "branch"; readonly branch: string }

export type CheckoutFolders = "all" | ReadonlyArray<string>

export type CheckoutState = {
  readonly dir: string
  readonly folders: CheckoutFolders
  readonly leftOut: ReadonlyArray<string>
  readonly prewarmedFrom: string | null
}

export const repositories = sqliteTable("holo_repositories", {
  id: text("id").primaryKey(),
  path: text("path").notNull().unique(),
  kind: text("kind").$type<RepositoryKind>().notNull(),
  custody: text("custody").notNull(),
  line: text("line"),
  prewarmScript: text("prewarm_script").notNull(),
  createdAt: text("created_at").notNull(),
})

export const versions = sqliteTable(
  "holo_versions",
  {
    id: text("id").primaryKey(),
    repository: text("repository").notNull(),
    commit: text("commit_sha").notNull(),
    folder: text("folder_sha").notNull(),
    ordinal: integer("ordinal").notNull(),
    parent: text("parent"),
    madeBy: text("made_by")
      .$type<"register" | "capture" | "merge" | "branch">()
      .notNull(),
    branch: text("branch"),
    createdAt: text("created_at").notNull(),
  },
  (table) => [index("holo_versions_repository").on(table.repository)],
)

export const heads = sqliteTable("holo_heads", {
  repository: text("repository").primaryKey(),
  version: text("version").notNull(),
  generation: integer("generation").notNull(),
})

export const branches = sqliteTable(
  "holo_branches",
  {
    id: text("id").primaryKey(),
    repository: text("repository").notNull(),
    groupId: text("group_id").notNull(),
    name: text("name").notNull(),
    base: text("base").notNull(),
    start: text("start", { mode: "json" }).$type<Start>().notNull(),
    checkout: text("checkout", { mode: "json" }).$type<CheckoutState>(),
    state: text("state").$type<"open" | "dropped">().notNull(),
    createdAt: text("created_at").notNull(),
  },
  (table) => [index("holo_branches_name").on(table.repository, table.name)],
)

export const held = sqliteTable(
  "holo_held",
  {
    branch: text("branch").notNull(),
    path: text("path").notNull(),
    kind: text("kind").$type<"file" | "gone" | "disk">().notNull(),
    address: text("address"),
    mode: text("mode"),
    basis: text("basis").notNull(),
  },
  (table) => [primaryKey({ columns: [table.branch, table.path] })],
)

export const reads = sqliteTable(
  "holo_reads",
  {
    branch: text("branch").notNull(),
    path: text("path").notNull(),
    version: text("version").notNull(),
  },
  (table) => [primaryKey({ columns: [table.branch, table.path] })],
)

export type SavedReason = "saved" | "turn" | "merge" | "restore" | "hand-over"

export const saved = sqliteTable(
  "holo_saved",
  {
    groupId: text("group_id").notNull(),
    number: integer("number").notNull(),
    branch: text("branch").notNull(),
    commit: text("commit_sha").notNull(),
    head: text("head_sha").notNull(),
    base: text("base").notNull(),
    bases: text("bases", { mode: "json" })
      .$type<Record<string, string>>()
      .notNull(),
    changed: text("changed", { mode: "json" })
      .$type<ReadonlyArray<string>>()
      .notNull(),
    reason: text("reason").$type<SavedReason>().notNull(),
    note: text("note"),
    createdAt: text("created_at").notNull(),
  },
  (table) => [primaryKey({ columns: [table.groupId, table.number] })],
)

type MergeAnswer =
  | {
      readonly kind: "merged"
      readonly commit: string
      readonly paths: ReadonlyArray<string>
    }
  | { readonly kind: "conflict"; readonly paths: ReadonlyArray<string> }
  | { readonly kind: "moved" }
  | { readonly kind: "refused"; readonly reason: string }

export const merges = sqliteTable(
  "holo_merges",
  {
    id: text("id").primaryKey(),
    branch: text("branch").notNull(),
    repository: text("repository").notNull(),
    onto: text("onto", { mode: "json" }).$type<Onto>().notNull(),
    state: text("state")
      .$type<"prepared" | "committed" | "refused">()
      .notNull(),
    expectedHead: text("expected_head"),
    newVersion: text("new_version"),
    answer: text("answer", { mode: "json" }).$type<MergeAnswer>(),
    createdAt: text("created_at").notNull(),
  },
  (table) => [index("holo_merges_branch").on(table.branch)],
)

export const arrivals = sqliteTable("holo_arrivals", {
  id: text("id").primaryKey(),
  fromBranch: text("from_branch").notNull(),
  ontoBranch: text("onto_branch").notNull(),
  paths: text("paths", { mode: "json" })
    .$type<ReadonlyArray<string>>()
    .notNull(),
  createdAt: text("created_at").notNull(),
})

export const operations = sqliteTable("holo_operations", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  at: text("at").notNull(),
  repository: text("repository"),
  branch: text("branch"),
  operation: text("operation").notNull(),
  detail: text("detail", { mode: "json" }).$type<unknown>(),
})

export const prewarmBases = sqliteTable(
  "holo_prewarm_bases",
  {
    repository: text("repository").notNull(),
    commit: text("commit_sha").notNull(),
    dir: text("dir").notNull(),
    outputs: text("outputs", { mode: "json" })
      .$type<ReadonlyArray<string>>()
      .notNull(),
    builtAt: text("built_at").notNull(),
  },
  (table) => [primaryKey({ columns: [table.repository, table.commit] })],
)
