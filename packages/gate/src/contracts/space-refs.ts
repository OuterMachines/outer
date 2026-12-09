import { Schema } from "effect"
import { GatewayNonEmptyStringSchema } from "@outer/gate/contracts/common"
import {
  OwnerPrincipalRefSchema,
  ownerPrincipalRefsEqual,
} from "@outer/gate/contracts/owner-principal"
import {
  SpaceRefSchema,
  SpaceTimestampSchema,
  type SpaceRef,
} from "@outer/gate/contracts/folder-space"

export const SPACE_REFS_SCHEMA_VERSION = "space-refs.v1" as const

export { SpaceRefSchema, type SpaceRef }

export const SpaceMountIdSchema = GatewayNonEmptyStringSchema.pipe(
  Schema.brand("SpaceMountId"),
)
export type SpaceMountId = Schema.Schema.Type<typeof SpaceMountIdSchema>

export const SpaceMountRevisionSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(1),
)

export const SpaceMountRefSchema = Schema.Struct({
  kind: Schema.Literal("space_mount"),
  treeOwner: OwnerPrincipalRefSchema,
  mountId: SpaceMountIdSchema,
  revision: SpaceMountRevisionSchema,
})
export type SpaceMountRef = Schema.Schema.Type<typeof SpaceMountRefSchema>

export const PersonalRootRefSchema = Schema.Struct({
  kind: Schema.Literal("personal_root"),
  treeOwner: OwnerPrincipalRefSchema,
  rootSpaceRef: SpaceRefSchema,
  rootMountRef: SpaceMountRefSchema,
}).check(
  Schema.makeFilter((root) =>
    ownerPrincipalRefsEqual(root.treeOwner, root.rootMountRef.treeOwner)
      ? undefined
      : "A personal root and its root mount must have the same tree owner.",
  ),
)
export type PersonalRootRef = Schema.Schema.Type<typeof PersonalRootRefSchema>

export const SpaceMountSchema = Schema.Struct({
  schemaVersion: Schema.Literal(SPACE_REFS_SCHEMA_VERSION),
  mountRef: SpaceMountRefSchema,
  spaceRef: SpaceRefSchema,
  parentMountRef: Schema.NullOr(SpaceMountRefSchema),
  createdAt: SpaceTimestampSchema,
}).check(
  Schema.makeFilter((mount) => {
    if (mount.parentMountRef === null) return undefined
    if (
      !ownerPrincipalRefsEqual(
        mount.mountRef.treeOwner,
        mount.parentMountRef.treeOwner,
      )
    ) {
      return "A Space mount and its parent must belong to the same viewer-relative tree."
    }
    return mount.mountRef.mountId === mount.parentMountRef.mountId
      ? "A Space mount cannot be its own parent."
      : undefined
  }),
)
export type SpaceMount = Schema.Schema.Type<typeof SpaceMountSchema>

export const SpaceBotLookSchema = Schema.Struct({
  agentName: GatewayNonEmptyStringSchema,
  avatar: Schema.NullOr(GatewayNonEmptyStringSchema),
  color: Schema.NullOr(GatewayNonEmptyStringSchema),
}).annotate({
  identifier: "SpaceBotLook",
  description:
    "How the person sees a Space they designated as one of their bots: its agent's name and look.",
})
export type SpaceBotLook = Schema.Schema.Type<typeof SpaceBotLookSchema>

export const SpaceMountPresentationSchema = Schema.Struct({
  label: Schema.NullOr(GatewayNonEmptyStringSchema),
  icon: Schema.NullOr(GatewayNonEmptyStringSchema),
  color: Schema.NullOr(GatewayNonEmptyStringSchema),
  collapsed: Schema.Boolean,
  bot: Schema.optional(SpaceBotLookSchema),
})
export type SpaceMountPresentation = Schema.Schema.Type<
  typeof SpaceMountPresentationSchema
>

export type SpaceMountProjectionNode = {
  readonly mountRef: SpaceMountRef
  readonly spaceRef: SpaceRef
  readonly position: number
  readonly presentation: SpaceMountPresentation
  readonly children: ReadonlyArray<SpaceMountProjectionNode>
}

export const SpaceMountProjectionNodeSchema = Schema.suspend(
  (): Schema.Decoder<SpaceMountProjectionNode> =>
    Schema.Struct({
      mountRef: SpaceMountRefSchema,
      spaceRef: SpaceRefSchema,
      position: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
      presentation: SpaceMountPresentationSchema,
      children: Schema.Array(SpaceMountProjectionNodeSchema),
    }),
).annotate({ identifier: "SpaceMountProjectionNode" })

function validatePersonalRootTree(
  rootRef: PersonalRootRef,
  root: SpaceMountProjectionNode,
): string | undefined {
  if (
    root.mountRef.mountId !== rootRef.rootMountRef.mountId ||
    root.mountRef.revision !== rootRef.rootMountRef.revision ||
    !ownerPrincipalRefsEqual(root.mountRef.treeOwner, rootRef.treeOwner) ||
    root.spaceRef.spaceId !== rootRef.rootSpaceRef.spaceId
  ) {
    return "A personal tree root must match the exact personal root Space and mount."
  }

  const mountIds = new Set<string>()
  const pending = [root]
  while (pending.length > 0) {
    const node = pending.pop()
    if (!node) break
    if (!ownerPrincipalRefsEqual(node.mountRef.treeOwner, rootRef.treeOwner)) {
      return "Every projected mount must belong to the authenticated viewer-relative tree."
    }
    if (mountIds.has(node.mountRef.mountId)) {
      return "A viewer-relative tree cannot project the same mount twice."
    }
    mountIds.add(node.mountRef.mountId)
    pending.push(...node.children)
  }
  return undefined
}

export const PersonalRootTreeProjectionSchema = Schema.Struct({
  schemaVersion: Schema.Literal(SPACE_REFS_SCHEMA_VERSION),
  rootRef: PersonalRootRefSchema,
  root: SpaceMountProjectionNodeSchema,
}).check(
  Schema.makeFilter(({ rootRef, root }) =>
    validatePersonalRootTree(rootRef, root),
  ),
)
export type PersonalRootTreeProjection = Schema.Schema.Type<
  typeof PersonalRootTreeProjectionSchema
>

const strictOptions = { onExcessProperty: "error" } as const

export const decodeSpaceRef = Schema.decodeUnknownSync(
  SpaceRefSchema,
  strictOptions,
)
export const decodeSpaceMountRef = Schema.decodeUnknownSync(
  SpaceMountRefSchema,
  strictOptions,
)
export const decodePersonalRootRef = Schema.decodeUnknownSync(
  PersonalRootRefSchema,
  strictOptions,
)
export const decodeSpaceMount = Schema.decodeUnknownSync(
  SpaceMountSchema,
  strictOptions,
)
export const decodePersonalRootTreeProjection = Schema.decodeUnknownSync(
  PersonalRootTreeProjectionSchema,
  strictOptions,
)

export const SpaceDesignationRefusalCodeSchema = Schema.Literals([
  "setup_not_finished",
  "main_does_not_move",
  "not_found",
  "not_owned",
  "account_space",
  "parent_not_a_bot",
  "cycle",
])
export type SpaceDesignationRefusalCode = Schema.Schema.Type<
  typeof SpaceDesignationRefusalCodeSchema
>

export const SpaceDesignationSchema = Schema.Struct({
  spaceId: GatewayNonEmptyStringSchema,
  spaceSlug: GatewayNonEmptyStringSchema,
  main: Schema.Boolean,
  look: SpaceBotLookSchema,
  parentSpaceId: Schema.NullOr(GatewayNonEmptyStringSchema),
}).annotate({
  identifier: "SpaceDesignation",
  description:
    "One Space the person designated as a bot. main is the one a request addressed to nowhere reaches; parentSpaceId is where it is mounted, null for Main.",
})
export type SpaceDesignation = Schema.Schema.Type<typeof SpaceDesignationSchema>

export const SpaceDesignationsSchema = Schema.Struct({
  setupFinished: Schema.Boolean,
  bots: Schema.Array(SpaceDesignationSchema),
}).annotate({
  identifier: "SpaceDesignations",
  description:
    "The person's bots, Main first. setupFinished turns true once onboarding designates Main; until then a request addressed to nowhere is refused as setup_not_finished.",
})
export type SpaceDesignations = Schema.Schema.Type<
  typeof SpaceDesignationsSchema
>

export const SpaceDesignateInputSchema = Schema.Struct({
  main: Schema.optional(Schema.Boolean),
  look: SpaceBotLookSchema,
}).annotate({
  identifier: "SpaceDesignateInput",
  description:
    "Designate a Space as one of the person's bots, or change its look. main designates the person's first Main; Main does not move once designated.",
})
export type SpaceDesignateInput = Schema.Schema.Type<
  typeof SpaceDesignateInputSchema
>

export const SpaceMountUnderInputSchema = Schema.Struct({
  parentSpaceSlug: Schema.NullOr(GatewayNonEmptyStringSchema),
}).annotate({
  identifier: "SpaceMountUnderInput",
  description:
    "Mount a Space under one of the person's bots, whose agent then reaches it with the subtree commands; null mounts it under Main.",
})
export type SpaceMountUnderInput = Schema.Schema.Type<
  typeof SpaceMountUnderInputSchema
>
