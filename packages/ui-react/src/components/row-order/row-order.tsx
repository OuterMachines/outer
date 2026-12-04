import * as stylex from "@stylexjs/stylex"
import {
  useState,
  type DragEvent as ReactDragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react"
import { styles as s } from "#components/row-order/row-order.stylex"

export type RowOrderItem = {
  readonly id: string
  readonly content: ReactNode
}

type RowOrderDrag = {
  readonly id: string
  readonly before?: string
}

const ROW = "data-row-order"

export const reordered = (
  all: ReadonlyArray<string>,
  moving: ReadonlyArray<string>,
  before: string,
) => {
  const rest = all.filter((id) => !moving.includes(id))
  const anchor = before === "" ? all.length : all.indexOf(before)
  const at = all
    .slice(0, anchor < 0 ? all.length : anchor)
    .filter((id) => !moving.includes(id)).length
  return [
    ...rest.slice(0, at),
    ...all.filter((id) => moving.includes(id)),
    ...rest.slice(at),
  ]
}

const dropBefore = (event: ReactDragEvent<HTMLElement>) =>
  [...event.currentTarget.querySelectorAll<HTMLElement>(`[${ROW}]`)].find(
    (row) => {
      const box = row.getBoundingClientRect()
      return event.clientY < box.top + box.height / 2
    },
  )?.dataset.rowOrder ?? ""

export function RowOrder({
  label,
  items: given,
  pending,
  divided = false,
  onReorder,
}: {
  readonly label: string
  readonly divided?: boolean
  readonly items: ReadonlyArray<RowOrderItem>
  readonly pending: boolean
  readonly onReorder: (ids: ReadonlyArray<string>) => void
}) {
  const [requested, setRequested] = useState<ReadonlyArray<string>>()
  const [settling, setSettling] = useState(pending)
  if (settling !== pending) {
    setSettling(pending)
    if (!pending) setRequested(undefined)
  }
  const [drag, setDrag] = useState<RowOrderDrag>()
  const ids = given.map((item) => item.id)
  const order =
    requested !== undefined &&
    requested.length === ids.length &&
    ids.every((id) => requested.includes(id))
      ? requested
      : ids
  const items = order.flatMap((id) =>
    given.filter((item) => item.id === id).slice(0, 1),
  )
  const movable = !pending && items.length > 1
  const apply = (next: ReadonlyArray<string>) => {
    if (next.every((id, index) => id === order[index])) return
    setRequested(next)
    onReorder(next)
  }
  const moveBy = (id: string, step: number, event: ReactKeyboardEvent) => {
    const index = order.indexOf(id)
    const target = index + step
    if (!movable || index < 0 || target < 0 || target >= order.length) return
    event.preventDefault()
    const next = order.filter((other) => other !== id)
    next.splice(target, 0, id)
    apply(next)
  }
  return (
    <div
      role="list"
      aria-label={label}
      {...stylex.props(s.list)}
      onDragOver={(event) => {
        if (drag === undefined) return
        event.preventDefault()
        event.dataTransfer.dropEffect = "move"
        const before = dropBefore(event)
        if (drag.before !== before) setDrag({ id: drag.id, before })
      }}
      onDragLeave={(event) => {
        if (
          drag === undefined ||
          (event.relatedTarget instanceof Node &&
            event.currentTarget.contains(event.relatedTarget))
        )
          return
        setDrag({ id: drag.id })
      }}
      onDrop={(event) => {
        if (drag === undefined) return
        event.preventDefault()
        setDrag(undefined)
        if (drag.before !== undefined)
          apply(reordered(order, [drag.id], drag.before))
      }}
    >
      {items.map((item, index) => (
        <div
          key={item.id}
          {...{ [ROW]: item.id }}
          role="listitem"
          draggable={movable}
          title={movable ? "Drag to reorder" : undefined}
          {...stylex.props(
            s.item,
            divided && s.divided,
            movable && s.movable,
            drag?.id === item.id && s.moving,
            drag?.before === item.id && s.dropBefore,
            drag?.before === "" && index === items.length - 1 && s.dropAfter,
          )}
          onKeyDown={(event) => {
            if (!event.altKey) return
            if (event.key === "ArrowUp") moveBy(item.id, -1, event)
            if (event.key === "ArrowDown") moveBy(item.id, 1, event)
          }}
          onDragStart={(event) => {
            event.dataTransfer.effectAllowed = "move"
            event.dataTransfer.setData("text/plain", item.id)
            setDrag({ id: item.id })
          }}
          onDragEnd={() => setDrag(undefined)}
        >
          {item.content}
        </div>
      ))}
    </div>
  )
}
