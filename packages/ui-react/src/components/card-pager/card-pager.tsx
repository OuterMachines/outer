import * as stylex from "@stylexjs/stylex"
import { createContext, useContext, type ReactNode } from "react"
import { IconButton } from "#components/icon-button/icon-button"
import { observeCardPages } from "#components/card-pager/card-pages-motion"
import { pages, styles } from "#components/card-pager/card-pager.stylex"

export type CardPagerPosition = {
  readonly index: number
  readonly count: number
  readonly noun: string
  readonly onMove: (step: -1 | 1) => void
}

const CardPagerContext = createContext<CardPagerPosition | undefined>(undefined)

export function CardPagerScope({
  pager,
  children,
}: {
  readonly pager: CardPagerPosition
  readonly children: ReactNode
}) {
  return <CardPagerContext value={pager}>{children}</CardPagerContext>
}

export function CardPagerHeading({
  children,
}: {
  readonly children: ReactNode
}) {
  const pager = useContext(CardPagerContext)
  return pager === undefined ? (
    children
  ) : (
    <div data-outer-card-heading {...stylex.props(styles.heading)}>
      <div {...stylex.props(styles.title)}>{children}</div>
      <CardPager {...pager} />
    </div>
  )
}

export function CardPager({ index, count, noun, onMove }: CardPagerPosition) {
  return (
    <div
      role="group"
      aria-label={`${noun} ${index + 1} of ${count}`}
      data-outer-card-pager
      {...stylex.props(styles.pager)}
    >
      <IconButton
        icon="back"
        label={`Previous ${noun}`}
        size="compact"
        disabled={index === 0}
        onPress={() => onMove(-1)}
      />
      <span aria-hidden {...stylex.props(styles.position)}>
        {index + 1} of {count}
      </span>
      <IconButton
        icon="chevron"
        label={`Next ${noun}`}
        size="compact"
        disabled={index === count - 1}
        onPress={() => onMove(1)}
      />
    </div>
  )
}

export function CardPages({
  shown,
  pages: entries,
}: {
  readonly shown: number
  readonly pages: ReadonlyArray<{
    readonly key: string
    readonly page: ReactNode
  }>
}) {
  return (
    <div ref={observeCardPages} {...stylex.props(pages.shown)}>
      {entries.map(({ key, page }, index) => (
        <div
          key={key}
          hidden={index !== shown}
          {...stylex.props(index === shown && pages.shown)}
        >
          {page}
        </div>
      ))}
    </div>
  )
}
