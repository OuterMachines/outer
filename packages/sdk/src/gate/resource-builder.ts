import {
  type ResourceFileEdit,
  reviewedFileChanges,
  confirmFileRevision,
} from "#gate/resource-file"
import { resourceReads } from "#gate/resource-read"
import { resourceInventory } from "#gate/resource-inventory"
import {
  SpaceResourceViewSchema,
  SpaceTemplateSchema,
  SpaceTemplateExportSchema,
  workflowTemplateVersion,
  type SpaceTemplate,
  type SpaceTemplateExport,
  SpaceResourcePlanSchema,
  SpaceResourceProposalSchema,
  BoundFolderContentSchema,
  type SpaceResourcePlan,
  type SpaceResourceView,
} from "@outer/gate/contracts/space-resources"
import { TaskFolderNameSchema } from "@outer/gate/contracts/space-folders"
import { Data, Effect, Schema, type Types } from "effect"
import {
  requestOuterGatewayInternalJson,
  type OuterGatewayTransportClient,
} from "#gate/gateway-client"

const requirement = Schema.Struct({
  alias: TaskFolderNameSchema,
  access: Schema.Literals(["read", "write"]),
  merge: Schema.Boolean,
  publish: Schema.optionalKey(Schema.Boolean),
})
const FolderRequirements = Schema.Struct({
  schemaVersion: Schema.Literal("outer.folder-requirements.v1"),
  folders: Schema.Array(requirement).check(
    Schema.makeFilter((items) =>
      new Set(items.map((item) => item.alias)).size === items.length &&
      items.every(
        (item) =>
          !(item.merge && item.publish) &&
          (!(item.merge || item.publish) || item.access === "write"),
      )
        ? undefined
        : "Folder requirements need distinct aliases and compatible rights.",
    ),
  ),
})
class UnresolvedFolder extends Data.TaggedError("UnresolvedFolder")<{
  readonly message: string
}> {}
type Edit =
  | {
      readonly kind: "attach"
      readonly folderId: string
      readonly alias: string
      readonly access: "read" | "write"
      readonly merge: boolean
      readonly publish?: boolean
      readonly shareWithMembers?: boolean
    }
  | { readonly kind: "detach"; readonly folderId: string }

export function resourceBuilder(
  gateway: OuterGatewayTransportClient,
  slug: string,
) {
  const edits = new Map<string, Edit>()
  const request = <A, I>(
    schema: Schema.Codec<A, I>,
    path: string,
    body?: unknown,
  ) =>
    Effect.tryPromise({
      try: () =>
        requestOuterGatewayInternalJson({
          client: gateway,
          method: body === undefined ? "GET" : "POST",
          path: "/gateway/v1/internal/space-folders/resources" + path,
          ...(body === undefined ? { query: { spaceId: slug } } : { body }),
        }),
      catch: (cause) => cause,
    }).pipe(
      Effect.flatMap(
        Schema.decodeUnknownEffect(
          Schema.Struct({ ok: Schema.Literal(true), data: schema }),
          { onExcessProperty: "error" },
        ),
      ),
      Effect.map((result) => result.data),
    )
  const view = () => request(SpaceResourceViewSchema, "")
  const exact = { onExcessProperty: "error" } as const
  const planEdits = (spaceId: string, changes: readonly Edit[]) =>
    Effect.gen(function* () {
      const proposal = yield* Schema.decodeUnknownEffect(
        SpaceResourceProposalSchema,
        exact,
      )({ schemaVersion: "outer.resource-proposal.v1", spaceId, changes })
      return yield* request(SpaceResourcePlanSchema, "/plan", proposal)
    })
  return {
    attach(
      folderId: string,
      options: {
        readonly as: string
        readonly access: "read" | "write"
        readonly merge?: boolean
        readonly publish?: boolean
        readonly shareWithMembers?: boolean
      },
    ) {
      const change: Types.Mutable<Extract<Edit, { kind: "attach" }>> = {
        kind: "attach",
        folderId,
        alias: options.as,
        access: options.access,
        merge: options.merge ?? false,
      }
      if (options.publish !== undefined) change.publish = options.publish
      if (options.shareWithMembers !== undefined)
        change.shareWithMembers = options.shareWithMembers
      edits.set(folderId, change)
    },
    detach(folderId: string) {
      edits.set(folderId, { kind: "detach", folderId })
    },
    inventory: resourceInventory(view),
    authorTemplate(input: {
      readonly folders: SpaceTemplate["folders"]
      readonly workflows: readonly Omit<
        SpaceTemplate["workflows"][number],
        "version"
      >[]
    }): Promise<SpaceTemplate> {
      return Effect.runPromise(
        Effect.gen(function* () {
          const workflows = input.workflows.map((definition) => ({
            ...definition,
            version: workflowTemplateVersion(definition),
          }))
          return yield* Schema.decodeUnknownEffect(
            SpaceTemplateSchema,
            exact,
          )({
            schemaVersion: "outer.space-template.v1",
            folders: input.folders,
            workflows,
          })
        }),
      )
    },
    exportTemplate(
      workflows?: SpaceTemplateExport["workflows"],
    ): Promise<SpaceTemplate> {
      return Effect.runPromise(
        Effect.gen(function* () {
          const { spaceId, revision } = yield* view()
          const body = yield* Schema.decodeUnknownEffect(
            SpaceTemplateExportSchema,
            exact,
          )({
            spaceId,
            revision,
            ...(workflows
              ? { workflows }
              : { workflows: [], includeInstalled: true }),
          })
          return yield* request(SpaceTemplateSchema, "/template", body)
        }),
      )
    },
    planTemplate(
      template: SpaceTemplate,
      selection: ReadonlyMap<string, string> = new Map(),
    ): Promise<SpaceResourcePlan> {
      return Effect.runPromise(
        Effect.gen(function* () {
          const portable = yield* Schema.decodeUnknownEffect(
            SpaceTemplateSchema,
            exact,
          )(template)
          for (const [alias, folderId] of selection)
            if (
              !folderId ||
              !portable.folders.some((folder) => folder.alias === alias)
            )
              return yield* Effect.fail(
                new UnresolvedFolder({
                  message: "Select an authorized Folder for a declared alias.",
                }),
              )
          const changes: Edit[] = []
          for (const folder of portable.folders) {
            const folderId = selection.get(folder.alias)
            if (!folderId) continue
            changes.push({
              kind: "attach",
              folderId,
              alias: folder.alias,
              access: folder.access,
              merge: folder.merge,
              publish: folder.publish,
            })
          }
          const { spaceId } = yield* view()
          const body = yield* Schema.decodeUnknownEffect(
            SpaceResourceProposalSchema,
            exact,
          )({
            schemaVersion: "outer.resource-proposal.v1",
            spaceId,
            changes,
            template: portable,
          })
          return yield* request(SpaceResourcePlanSchema, "/plan", body)
        }),
      )
    },
    resources(): Promise<SpaceResourceView> {
      return Effect.runPromise(view())
    },
    plan(): Promise<SpaceResourcePlan> {
      const changes = [...edits.values()]
      return Effect.runPromise(
        Effect.gen(function* () {
          const { spaceId } = yield* view()
          return yield* planEdits(spaceId, changes)
        }),
      )
    },
    planResourceFile(edit: ResourceFileEdit): Promise<SpaceResourcePlan> {
      return Effect.runPromise(
        Effect.gen(function* () {
          const current = yield* view()
          const changes = yield* reviewedFileChanges(edit, current)
          const plan = yield* planEdits(current.spaceId, changes)
          yield* confirmFileRevision(current.revision, plan.revision)
          return plan
        }),
      )
    },
    deploy(reviewed: SpaceResourcePlan): Promise<SpaceResourceView> {
      return Effect.runPromise(
        Effect.gen(function* () {
          const plan = yield* Schema.decodeUnknownEffect(
            SpaceResourcePlanSchema,
            exact,
          )(reviewed)
          const current = yield* view()
          if (current.spaceId !== plan.proposal.spaceId)
            return yield* Effect.fail(
              new UnresolvedFolder({
                message: "This plan belongs to a different Space.",
              }),
            )
          const result = yield* request(
            SpaceResourceViewSchema,
            "/deploy",
            plan,
          )
          for (const change of plan.proposal.changes) {
            const held = edits.get(change.folderId)
            if (
              held?.kind === change.kind &&
              (held.kind === "detach" ||
                (change.kind === "attach" &&
                  held.alias === change.alias &&
                  held.merge === change.merge &&
                  held.publish === change.publish &&
                  held.shareWithMembers === change.shareWithMembers &&
                  held.access === change.access))
            )
              edits.delete(change.folderId)
          }
          return result
        }),
      )
    },
    ...resourceReads(view, (body) =>
      request(BoundFolderContentSchema, "/read", body),
    ),
    exportFolderRequirements(): Promise<typeof FolderRequirements.Type> {
      return Effect.runPromise(
        view().pipe(
          Effect.map(({ bindings }) => ({
            schemaVersion: "outer.folder-requirements.v1" as const,
            folders: bindings.map(({ alias, actions }) => ({
              alias,
              access: actions.includes("stage")
                ? ("write" as const)
                : ("read" as const),
              merge: actions.includes("merge"),
              ...(actions.includes("publish") ? { publish: true } : {}),
            })),
          })),
        ),
      )
    },
    matchFolderRequirements(
      input: typeof FolderRequirements.Type,
      selection: ReadonlyMap<string, string>,
    ) {
      return Effect.runPromise(
        Effect.gen(function* () {
          const template = yield* Schema.decodeUnknownEffect(
            FolderRequirements,
            exact,
          )(input)
          const matched = new Map<string, Edit>()
          for (const item of template.folders) {
            const folderId = selection.get(item.alias)
            if (!folderId || matched.has(folderId) || edits.has(folderId))
              return yield* Effect.fail(
                new UnresolvedFolder({
                  message:
                    "Choose a distinct local Folder for " + item.alias + ".",
                }),
              )
            matched.set(folderId, { kind: "attach", folderId, ...item })
          }
          for (const [key, change] of matched) edits.set(key, change)
          return yield* Effect.void
        }),
      )
    },
  }
}
