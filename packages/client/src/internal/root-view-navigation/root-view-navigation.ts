import { Queue } from "effect"
import { createContext, createElement, type ReactNode, useContext } from "react"

const OuterRootViewNavigationCatalogTypeId = Symbol(
  "@outer/client/OuterRootViewNavigationCatalog",
)

export interface OuterRootViewNavigationCatalog {
  readonly [OuterRootViewNavigationCatalogTypeId]: typeof OuterRootViewNavigationCatalogTypeId
  readonly back: () => void
  readonly dismissOverlay: () => void
  /** Opens a Space's thread as a new history entry. */
  readonly openSpace: (
    space: string,
    options?: { readonly replace: boolean },
  ) => void
  /** Opens a canonical Web/Desktop address as a new history entry. */
  readonly open: (
    pathname: string,
    search: string,
    options?: { readonly replace: boolean },
  ) => void
}

export type OuterRootViewNavigationEvent =
  | { readonly _tag: "root-view-back" }
  | { readonly _tag: "overlay-dismiss" }
  | {
      readonly _tag: "space-open"
      readonly space: string
      readonly replace?: boolean
    }
  | {
      readonly _tag: "route-open"
      readonly pathname: string
      readonly search: string
      readonly replace?: boolean
    }

export interface OuterRootViewNavigationOwner {
  readonly catalog: OuterRootViewNavigationCatalog
  readonly install: (queue: Queue.Enqueue<OuterRootViewNavigationEvent>) => void
  readonly invalidate: () => void
}

class OuterRootViewNavigationDefect extends Error {
  readonly _tag = "OuterRootViewNavigationDefect"
}

export const makeOuterRootViewNavigationOwner =
  (): OuterRootViewNavigationOwner => {
    let installedQueue: Queue.Enqueue<OuterRootViewNavigationEvent> | undefined
    let invalidated = false

    const catalog: OuterRootViewNavigationCatalog = Object.freeze({
      [OuterRootViewNavigationCatalogTypeId]:
        OuterRootViewNavigationCatalogTypeId,
      dismissOverlay() {
        if (invalidated || installedQueue === undefined) return
        Queue.offerUnsafe(installedQueue, { _tag: "overlay-dismiss" })
      },
      back() {
        const queue = installedQueue
        if (invalidated || queue === undefined) return
        Queue.offerUnsafe(queue, { _tag: "root-view-back" })
      },
      openSpace(space: string, options?: { readonly replace: boolean }) {
        const queue = installedQueue
        if (invalidated || queue === undefined) return
        Queue.offerUnsafe(queue, {
          _tag: "space-open",
          space,
          replace: options?.replace,
        })
      },
      open(
        pathname: string,
        search: string,
        options?: { readonly replace: boolean },
      ) {
        const queue = installedQueue
        if (invalidated || queue === undefined) return
        Queue.offerUnsafe(queue, {
          _tag: "route-open",
          pathname,
          search,
          replace: options?.replace,
        })
      },
    } as const)

    return Object.freeze({
      catalog,
      install(queue: Queue.Enqueue<OuterRootViewNavigationEvent>) {
        if (invalidated) {
          throw new OuterRootViewNavigationDefect(
            "Task View navigation cannot install after application release.",
          )
        }
        if (installedQueue !== undefined) {
          throw new OuterRootViewNavigationDefect(
            "Task View navigation may bind only one router queue.",
          )
        }
        installedQueue = queue
      },
      invalidate() {
        if (invalidated) return
        invalidated = true
        installedQueue = undefined
      },
    })
  }

const OuterRootViewNavigationContext = createContext<
  OuterRootViewNavigationCatalog | undefined
>(undefined)

export function OuterRootViewNavigationProvider(props: {
  readonly catalog: OuterRootViewNavigationCatalog
  readonly children: ReactNode
}) {
  return createElement(
    OuterRootViewNavigationContext,
    { value: props.catalog },
    props.children,
  )
}

export function useOuterRootViewNavigation(): OuterRootViewNavigationCatalog {
  const catalog = useContext(OuterRootViewNavigationContext)
  if (catalog === undefined) {
    throw new OuterRootViewNavigationDefect(
      "Task View requires its application-owned navigation catalog.",
    )
  }
  return catalog
}
