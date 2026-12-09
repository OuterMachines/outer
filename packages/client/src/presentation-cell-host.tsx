import { createContext, useCallback, useContext, type ReactNode } from "react"

import {
  type OuterClientPresentationCellHost,
  type OuterClientPresentationCellOccurrence,
  attachOuterClientPresentationCell,
} from "#internal/presentation-cell-host"

const OuterClientPresentationCellHostContext = createContext<
  OuterClientPresentationCellHost | undefined
>(undefined)

export function OuterClientPresentationCellHostProvider({
  host,
  children,
}: {
  readonly host: OuterClientPresentationCellHost
  readonly children: ReactNode
}) {
  return (
    <OuterClientPresentationCellHostContext value={host}>
      {children}
    </OuterClientPresentationCellHostContext>
  )
}

export function PresentationCellHost({
  occurrence,
}: {
  readonly occurrence: OuterClientPresentationCellOccurrence
}) {
  const host = useContext(OuterClientPresentationCellHostContext)
  if (host === undefined) {
    throw new Error(
      "PresentationCellHost requires its application-owned physical Host.",
    )
  }
  const attach = useCallback(
    (container: HTMLElement | null) =>
      attachOuterClientPresentationCell(host, occurrence, container),
    [host, occurrence],
  )
  return (
    <section
      ref={attach}
      aria-label="Plugin presentation"
      data-testid="outer-presentation-cell-host"
    />
  )
}
