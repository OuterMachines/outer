import { Effect, Option, Schema } from "effect"

const SPACE_ORDER_KEY = "outer.space-order.v1"

const SpaceOrderSchema = Schema.Array(Schema.String)
type SpaceOrder = typeof SpaceOrderSchema.Type

const SpaceOrderJsonSchema = Schema.fromJsonString(SpaceOrderSchema)

export const readSpaceOrder = (): SpaceOrder =>
  Effect.runSync(
    Effect.try(() => globalThis.localStorage.getItem(SPACE_ORDER_KEY)).pipe(
      Effect.map((text) =>
        Option.getOrElse(
          Schema.decodeUnknownOption(SpaceOrderJsonSchema)(text),
          (): SpaceOrder => [],
        ),
      ),
      Effect.orElseSucceed((): SpaceOrder => []),
    ),
  )

export const writeSpaceOrder = (order: SpaceOrder): void =>
  Effect.runSync(
    Effect.try(() =>
      globalThis.localStorage.setItem(
        SPACE_ORDER_KEY,
        Schema.encodeSync(SpaceOrderJsonSchema)(order),
      ),
    ).pipe(Effect.ignore),
  )

export const orderSpaces = <Item extends { readonly id: string }>(input: {
  readonly items: ReadonlyArray<Item>
  readonly order: SpaceOrder
  readonly pinned: string
}): ReadonlyArray<Item> => {
  const rank = (item: Item) => {
    const index = input.order.indexOf(item.id)
    return index === -1 ? input.order.length : index
  }
  return [
    ...input.items.filter((item) => item.id === input.pinned),
    ...input.items
      .filter((item) => item.id !== input.pinned)
      .map((item, position) => ({ item, position }))
      .toSorted(
        (left, right) =>
          rank(left.item) - rank(right.item) || left.position - right.position,
      )
      .map(({ item }) => item),
  ]
}

export const reorderedSpaces = (input: {
  readonly order: SpaceOrder
  readonly moved: ReadonlyArray<string>
}): SpaceOrder => [
  ...input.moved,
  ...input.order.filter((id) => !input.moved.includes(id)),
]
