import * as Schema from "effect/Schema"
import type * as SchemaAST from "effect/SchemaAST"
import type { GatewayUnknownValue } from "@outer/gate/contracts/common"

export const ContractRevisionSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(0),
)

const ContractDirectionSchema = Schema.Literals(["request", "response"])
export type ContractDirection = typeof ContractDirectionSchema.Type

export const CONTRACT_EVERY_ITEM = "*"
export const CONTRACT_EVERY_EVENT = "event"

export type ContractChange =
  | { readonly kind: "rename"; readonly to: string }
  | { readonly kind: "remove"; readonly restore?: Schema.Json }
  | { readonly kind: "add"; readonly value: Schema.Json }
  | {
      readonly kind: "default"
      readonly value: Schema.Json
      readonly requiredBy: "newer" | "older"
    }
  | {
      readonly kind: "literals"
      readonly map: Readonly<Record<string, string>>
    }
  | {
      readonly kind: "transform"
      readonly upgrade: (value: GatewayUnknownValue) => GatewayUnknownValue
      readonly downgrade: (value: GatewayUnknownValue) => GatewayUnknownValue
    }
  | { readonly kind: "retire" }

export type ContractRule = {
  readonly id: string
  readonly message: string
  readonly direction: ContractDirection
  readonly pointer: string
  readonly tokens: ReadonlyArray<string>
  readonly change: ContractChange
}

export class ContractRuleError extends Schema.TaggedError<ContractRuleError>()(
  "ContractRuleError",
  { rule: Schema.String, message: Schema.String },
) {}

const ContractRuleNamingSchema = Schema.Struct({
  id: Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9._-]{0,127}$/u)),
  message: Schema.String.check(
    Schema.isPattern(
      /^(?:http|runtime|app|event|journal|peer|lead):[A-Za-z0-9._-]+$|^event$/u,
    ),
  ),
  direction: ContractDirectionSchema,
  pointer: Schema.String.check(Schema.isPattern(/^(?:\/(?:[^~/]|~[01])*)*$/u)),
})

export function contractPointerTokens(pointer: string): ReadonlyArray<string> {
  return pointer === ""
    ? []
    : pointer
        .slice(1)
        .split("/")
        .map((token) => token.replaceAll("~1", "/").replaceAll("~0", "~"))
}

export function contractPointer(tokens: ReadonlyArray<string>): string {
  return tokens
    .map((token) => `/${token.replaceAll("~", "~0").replaceAll("/", "~1")}`)
    .join("")
}

export function contractPointersOverlap(
  left: ReadonlyArray<string>,
  right: ReadonlyArray<string>,
): boolean {
  const [shorter, longer] =
    left.length <= right.length ? [left, right] : [right, left]
  return shorter.every(
    (token, index) =>
      token === longer[index] ||
      token === CONTRACT_EVERY_ITEM ||
      longer[index] === CONTRACT_EVERY_ITEM,
  )
}

export const CONTRACT_SIGNED_ANNOTATION = "x-outer-signed"
export const SIGNED_CONTRACT_BODY = { [CONTRACT_SIGNED_ANNOTATION]: true }
export const CONTRACT_KEPT_EXACT_ANNOTATION = "x-outer-kept-exact"
export const KEPT_EXACT_CONTRACT_BODY = {
  [CONTRACT_KEPT_EXACT_ANNOTATION]: true,
}

const SIGNED_ONLY: ReadonlyArray<string> = [CONTRACT_SIGNED_ANNOTATION]
const SIGNED_OR_KEPT_EXACT: ReadonlyArray<string> = [
  CONTRACT_SIGNED_ANNOTATION,
  CONTRACT_KEPT_EXACT_ANNOTATION,
]

function isMarked(ast: SchemaAST.AST, marks: ReadonlyArray<string>): boolean {
  return [
    ast.annotations,
    ...(ast.checks ?? []).map((check) => check.annotations),
  ].some((annotations) => marks.some((mark) => annotations?.[mark] === true))
}

const markedPointersByComputer = new Map<
  ReadonlyArray<string>,
  WeakMap<SchemaAST.AST, ReadonlyArray<ReadonlyArray<string>>>
>([
  [SIGNED_ONLY, new WeakMap()],
  [SIGNED_OR_KEPT_EXACT, new WeakMap()],
])

function markedPointersOf(
  ast: SchemaAST.AST,
  marks: ReadonlyArray<string>,
  visiting: ReadonlySet<SchemaAST.AST>,
): ReadonlyArray<ReadonlyArray<string>> {
  if (isMarked(ast, marks)) return [[]]
  const cache = markedPointersByComputer.get(marks)
  const known = cache?.get(ast)
  if (known !== undefined) return known
  if (visiting.has(ast)) return []
  const inside = new Set([...visiting, ast])
  const under = (
    token: string,
    child: SchemaAST.AST,
  ): ReadonlyArray<ReadonlyArray<string>> =>
    markedPointersOf(child, marks, inside).map((tokens) => [token, ...tokens])
  const found =
    ast._tag === "Objects"
      ? [
          ...ast.propertySignatures.flatMap((property) =>
            under(String(property.name), property.type),
          ),
          ...ast.indexSignatures.flatMap((index) =>
            under(CONTRACT_EVERY_ITEM, index.type),
          ),
        ]
      : ast._tag === "Arrays"
        ? [...ast.elements, ...ast.rest].flatMap((item) =>
            under(CONTRACT_EVERY_ITEM, item),
          )
        : ast._tag === "Union"
          ? ast.types.flatMap((member) =>
              markedPointersOf(member, marks, inside),
            )
          : ast._tag === "Suspend"
            ? markedPointersOf(ast.thunk(), marks, inside)
            : []
  cache?.set(ast, found)
  return found
}

export function contractSignedPointers(
  schema: Schema.Top,
): ReadonlyArray<ReadonlyArray<string>> {
  return markedPointersOf(schema.ast, SIGNED_ONLY, new Set())
}

export function contractExactPointers(
  schema: Schema.Top,
): ReadonlyArray<ReadonlyArray<string>> {
  return markedPointersOf(schema.ast, SIGNED_OR_KEPT_EXACT, new Set())
}

function invalid(id: string, message: string): never {
  throw new ContractRuleError({ rule: id, message })
}

export function contractRule(input: {
  readonly id: string
  readonly message: string
  readonly direction: ContractDirection
  readonly pointer: string
  readonly change: ContractChange
}): ContractRule {
  const named = Schema.decodeUnknownSync(ContractRuleNamingSchema)({
    id: input.id,
    message: input.message,
    direction: input.direction,
    pointer: input.pointer,
  })
  const tokens = contractPointerTokens(named.pointer)
  const last = tokens.at(-1)
  const change = input.change
  if (change.kind === "retire") {
    if (tokens.length > 0)
      invalid(named.id, "A retired message is named by the empty pointer.")
  } else if (last === undefined) {
    invalid(named.id, "Only a retired message may use the empty pointer.")
  } else if (
    last === CONTRACT_EVERY_ITEM &&
    (change.kind === "rename" ||
      change.kind === "remove" ||
      change.kind === "add" ||
      change.kind === "default")
  ) {
    invalid(
      named.id,
      "A field is renamed, removed, added or given a default by its own name.",
    )
  }
  if (change.kind === "default" && !named.message.startsWith("peer:"))
    invalid(
      named.id,
      "Only a peer rule gives a field a default; an app rule changes whether a field is required with a transform at the field's parent, since a transform is never called for an absent field.",
    )
  if (
    change.kind === "rename" &&
    (change.to.length === 0 ||
      change.to === last ||
      change.to === CONTRACT_EVERY_ITEM)
  )
    invalid(named.id, "A rename names another field.")
  if (change.kind === "literals") {
    const newer = Object.values(change.map)
    if (newer.length === 0 || new Set(newer).size !== newer.length)
      invalid(
        named.id,
        "A literal map maps each older literal to its own newer literal.",
      )
  }
  return { ...named, tokens, change }
}
