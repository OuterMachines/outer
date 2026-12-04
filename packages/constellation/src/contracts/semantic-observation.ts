import { Schema } from "effect"

import { ActionDefinitionIdSchema } from "#contracts/action"

const SemanticTextControlOrSeparator = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u
const SemanticTextWhitespace = /\p{White_Space}/u
const SemanticNodeIdPattern = /^sn_0(?:_(?:[0-9]|[1-5][0-9]|6[0-3]))*$/u

const semanticTextIssue = (value: string): string | undefined => {
  const scalars = Array.from(value)
  if (scalars.length < 1 || scalars.length > 512) {
    return "Expected between 1 and 512 Unicode scalar values"
  }
  if (value !== value.normalize("NFC")) {
    return "Expected NFC-normalized semantic text"
  }
  if (SemanticTextControlOrSeparator.test(value)) {
    return "Expected semantic text without Cc, Cf, Cs, Zl, or Zp scalars"
  }
  if (
    scalars.some(
      (scalar) => scalar !== " " && SemanticTextWhitespace.test(scalar),
    )
  ) {
    return "Expected U+0020 SPACE as the only whitespace scalar"
  }
  if (value.startsWith(" ") || value.endsWith(" ") || value.includes("  ")) {
    return "Expected semantic text without leading, trailing, or consecutive spaces"
  }
  return undefined
}

export const SemanticTextSchema = Schema.String.check(
  Schema.makeFilter(semanticTextIssue),
)
export type SemanticText = Schema.Schema.Type<typeof SemanticTextSchema>

const SemanticNodeIdSchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(128),
  Schema.isPattern(SemanticNodeIdPattern),
).pipe(Schema.brand("SemanticNodeId"))
export type SemanticNodeId = Schema.Schema.Type<typeof SemanticNodeIdSchema>

export const SemanticRoleSchema = Schema.Literals([
  "application",
  "region",
  "group",
  "heading",
  "list",
  "list-item",
  "status",
  "alert",
  "text",
  "button",
  "checkbox",
])
export type SemanticRole = Schema.Schema.Type<typeof SemanticRoleSchema>

const SemanticNodeStateSchema = Schema.Struct({
  disabled: Schema.Boolean,
  busy: Schema.Boolean,
  selected: Schema.NullOr(Schema.Boolean),
  expanded: Schema.NullOr(Schema.Boolean),
  checked: Schema.NullOr(
    Schema.Union([Schema.Boolean, Schema.Literal("mixed")]),
  ),
  pressed: Schema.NullOr(
    Schema.Union([Schema.Boolean, Schema.Literal("mixed")]),
  ),
})

const SemanticNodeAccessibilitySchema = Schema.Struct({
  description: Schema.NullOr(SemanticTextSchema),
  valueText: Schema.NullOr(SemanticTextSchema),
  focusable: Schema.Boolean,
  focused: Schema.Boolean,
  live: Schema.Literals(["off", "polite", "assertive"]),
  level: Schema.NullOr(Schema.Literals([1, 2, 3, 4, 5, 6])),
})

const SemanticRelationshipSchema = Schema.Struct({
  kind: Schema.Literals(["labelled-by", "described-by", "controls"]),
  target: SemanticNodeIdSchema,
})

const SemanticActionReferenceSchema = Schema.Struct({
  id: ActionDefinitionIdSchema,
  availability: Schema.Literals(["enabled", "disabled"]),
})

type SemanticNodeState = Schema.Schema.Type<typeof SemanticNodeStateSchema>
type SemanticNodeStateEncoded = Schema.Codec.Encoded<
  typeof SemanticNodeStateSchema
>
type SemanticNodeAccessibility = Schema.Schema.Type<
  typeof SemanticNodeAccessibilitySchema
>
type SemanticNodeAccessibilityEncoded = Schema.Codec.Encoded<
  typeof SemanticNodeAccessibilitySchema
>
type SemanticRelationship = Schema.Schema.Type<
  typeof SemanticRelationshipSchema
>
type SemanticRelationshipEncoded = Schema.Codec.Encoded<
  typeof SemanticRelationshipSchema
>
type SemanticActionReference = Schema.Schema.Type<
  typeof SemanticActionReferenceSchema
>
type SemanticActionReferenceEncoded = Schema.Codec.Encoded<
  typeof SemanticActionReferenceSchema
>

interface SemanticNodeRecursive {
  readonly id: SemanticNodeId
  readonly role: SemanticRole
  readonly name: SemanticText | null
  readonly state: SemanticNodeState
  readonly accessibility: SemanticNodeAccessibility
  readonly relationships: ReadonlyArray<SemanticRelationship>
  readonly actions: ReadonlyArray<SemanticActionReference>
  readonly children: ReadonlyArray<SemanticNodeRecursive>
}

interface SemanticNodeRecursiveEncoded {
  readonly id: Schema.Codec.Encoded<typeof SemanticNodeIdSchema>
  readonly role: Schema.Codec.Encoded<typeof SemanticRoleSchema>
  readonly name: Schema.Codec.Encoded<typeof SemanticTextSchema> | null
  readonly state: SemanticNodeStateEncoded
  readonly accessibility: SemanticNodeAccessibilityEncoded
  readonly relationships: ReadonlyArray<SemanticRelationshipEncoded>
  readonly actions: ReadonlyArray<SemanticActionReferenceEncoded>
  readonly children: ReadonlyArray<SemanticNodeRecursiveEncoded>
}

const SemanticNodeSchema: Schema.Codec<
  SemanticNodeRecursive,
  SemanticNodeRecursiveEncoded
> = Schema.Struct({
  id: SemanticNodeIdSchema,
  role: SemanticRoleSchema,
  name: Schema.NullOr(SemanticTextSchema),
  state: SemanticNodeStateSchema,
  accessibility: SemanticNodeAccessibilitySchema,
  relationships: Schema.Array(SemanticRelationshipSchema),
  actions: Schema.Array(SemanticActionReferenceSchema),
  children: Schema.Array(Schema.suspend(() => SemanticNodeSchema)),
})

const compareAscii = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0

const expectedNodeId = (
  parentId: string | undefined,
  childIndex: number,
): string => (parentId === undefined ? "sn_0" : `${parentId}_${childIndex}`)

const semanticObservationIssue = (observation: {
  readonly version: 1
  readonly root: SemanticNodeRecursive
}): string | undefined => {
  const nodeIds = new Set<string>()
  const relationships: Array<{
    readonly owner: string
    readonly relationship: SemanticRelationship
  }> = []
  let nodeCount = 0

  const visit = (
    node: SemanticNodeRecursive,
    parentId: string | undefined,
    childIndex: number,
    depth: number,
  ): string | undefined => {
    nodeCount += 1
    if (nodeCount > 256) return "Expected at most 256 semantic nodes"
    if (depth > 16) return "Expected semantic node depth at most 16"
    if (node.children.length > 64) {
      return "Expected at most 64 direct semantic children"
    }

    const expectedId = expectedNodeId(parentId, childIndex)
    if (node.id !== expectedId) {
      return `Expected semantic node id ${expectedId}`
    }
    if (depth === 0 && node.role !== "application") {
      return "Expected the semantic root role to be application"
    }
    if (nodeIds.has(node.id)) return "Expected unique semantic node ids"
    nodeIds.add(node.id)

    if (node.accessibility.focused && !node.accessibility.focusable) {
      return "Expected a focused semantic node to be focusable"
    }
    if (node.role !== "list-item" && node.state.selected !== null) {
      return "Expected selected to be null outside list-item nodes"
    }
    if (node.role !== "button" && node.state.expanded !== null) {
      return "Expected expanded to be null outside button nodes"
    }
    if (node.role !== "checkbox" && node.state.checked !== null) {
      return "Expected checked to be null outside checkbox nodes"
    }
    if (node.role !== "button" && node.state.pressed !== null) {
      return "Expected pressed to be null outside button nodes"
    }
    if (node.role !== "heading" && node.accessibility.level !== null) {
      return "Expected level to be null outside heading nodes"
    }

    let previousRelationship: SemanticRelationship | undefined
    for (const relationship of node.relationships) {
      if (
        previousRelationship !== undefined &&
        (compareAscii(previousRelationship.kind, relationship.kind) > 0 ||
          (previousRelationship.kind === relationship.kind &&
            compareAscii(previousRelationship.target, relationship.target) >=
              0))
      ) {
        return "Expected unique relationships in canonical ASCII order"
      }
      relationships.push({ owner: node.id, relationship })
      previousRelationship = relationship
    }

    let previousAction: SemanticActionReference | undefined
    for (const action of node.actions) {
      if (
        previousAction !== undefined &&
        compareAscii(previousAction.id, action.id) >= 0
      ) {
        return "Expected unique Actions in canonical ASCII order"
      }
      previousAction = action
    }

    for (const [index, child] of node.children.entries()) {
      const issue = visit(child, node.id, index, depth + 1)
      if (issue !== undefined) return issue
    }
    return undefined
  }

  const structuralIssue = visit(observation.root, undefined, 0, 0)
  if (structuralIssue !== undefined) return structuralIssue

  for (const { owner, relationship } of relationships) {
    if (relationship.target === owner) {
      return "Expected semantic relationships not to target their owner"
    }
    if (!nodeIds.has(relationship.target)) {
      return "Expected semantic relationship targets in the same observation"
    }
  }
  return undefined
}

export const SemanticObservationSchema = Schema.Struct({
  version: Schema.Literal(1),
  root: SemanticNodeSchema,
}).check(Schema.makeFilter(semanticObservationIssue))
export type SemanticObservation = Schema.Schema.Type<
  typeof SemanticObservationSchema
>
export type SemanticNode = SemanticObservation["root"]

export const decodeSemanticObservation = Schema.decodeUnknownSync(
  SemanticObservationSchema,
  { onExcessProperty: "error" },
)
