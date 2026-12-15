import { OuterNameSchema } from "@outer/gate/contracts/addresses"
import {
  type Projection,
  type ProjectionSnapshot,
  useProjection,
} from "@outer/constellation"
import { Effect, Schema } from "effect"
import { createContext, createElement, type ReactNode, useContext } from "react"

/**
 * The client's current Web/Desktop route as a read-only Projection. The
 * surface router publishes it from history; composition regions such as the
 * sidebar read it so selection follows the address, including deep links.
 */
export const OuterClientRouteStateSchema = Schema.Struct({
  version: Schema.Literal(1),
  pathname: Schema.String,
  search: Schema.String,
  /** The Space whose thread the current route presents, if any. */
  space: Schema.UndefinedOr(OuterNameSchema),
  lastSpace: Schema.optional(OuterNameSchema),
})
export type OuterClientRouteState = typeof OuterClientRouteStateSchema.Type

export interface OuterClientRouteProjection {
  readonly projection: Projection<typeof OuterClientRouteStateSchema>
  readonly publish: (state: OuterClientRouteState) => Effect.Effect<void>
}

const decodeRouteState = Schema.decodeUnknownSync(OuterClientRouteStateSchema, {
  onExcessProperty: "error",
})

const frozenSnapshot = (
  version: number,
  value: OuterClientRouteState,
): ProjectionSnapshot<typeof OuterClientRouteStateSchema> =>
  Object.freeze({ version, value: Object.freeze(value) })

export const makeOuterClientRouteProjection =
  (): Effect.Effect<OuterClientRouteProjection> =>
    Effect.sync(() => {
      let snapshot = frozenSnapshot(
        0,
        decodeRouteState({
          version: 1,
          pathname: "/",
          search: "",
          space: undefined,
        }),
      )
      const listeners = new Set<() => void>()
      const projection: Projection<typeof OuterClientRouteStateSchema> =
        Object.freeze({
          id: "outer.client.route",
          schema: OuterClientRouteStateSchema,
          getSnapshot: () => snapshot,
          subscribe: (listener: () => void) => {
            listeners.add(listener)
            return () => {
              listeners.delete(listener)
            }
          },
        })
      const publish = (state: OuterClientRouteState): Effect.Effect<void> =>
        Effect.sync(() => {
          const value = decodeRouteState({
            ...state,
            lastSpace: state.space ?? snapshot.value.lastSpace,
          })
          const current = snapshot.value
          if (
            current.pathname === value.pathname &&
            current.search === value.search &&
            current.space === value.space
          ) {
            return
          }
          snapshot = frozenSnapshot(snapshot.version + 1, value)
          for (const listener of Array.from(listeners)) listener()
        })
      return Object.freeze({ projection, publish })
    })

const OuterClientRouteProjectionContext = createContext<
  Projection<typeof OuterClientRouteStateSchema> | undefined
>(undefined)

export function OuterClientRouteProjectionProvider(props: {
  readonly projection: Projection<typeof OuterClientRouteStateSchema>
  readonly children: ReactNode
}) {
  return createElement(
    OuterClientRouteProjectionContext,
    { value: props.projection },
    props.children,
  )
}

const selectSpace = (
  snapshot: ProjectionSnapshot<typeof OuterClientRouteStateSchema>,
): OuterClientRouteState["space"] => snapshot.value.space

const absentProjection: Projection<typeof OuterClientRouteStateSchema> =
  Object.freeze({
    id: "outer.client.route.absent",
    schema: OuterClientRouteStateSchema,
    getSnapshot: () =>
      frozenSnapshot(
        0,
        decodeRouteState({
          version: 1,
          pathname: "/",
          search: "",
          space: undefined,
        }),
      ),
    subscribe: () => () => {},
  })

/** The Space the current route presents, or undefined outside a Space thread. */
export function useOuterClientRouteSpace(): OuterClientRouteState["space"] {
  const projection = useContext(OuterClientRouteProjectionContext)
  return useProjection(projection ?? absentProjection, selectSpace)
}

export function useOuterClientLastRouteSpace(): OuterClientRouteState["space"] {
  const projection = useContext(OuterClientRouteProjectionContext)
  return useProjection(
    projection ?? absentProjection,
    (snapshot) => snapshot.value.lastSpace,
  )
}

const selectSettingsSection = (
  snapshot: ProjectionSnapshot<typeof OuterClientRouteStateSchema>,
): string | undefined =>
  snapshot.value.pathname === "/settings"
    ? (new URLSearchParams(snapshot.value.search).get("section") ?? "general")
    : undefined

const selectComputersSelection = (
  snapshot: ProjectionSnapshot<typeof OuterClientRouteStateSchema>,
): string | undefined => {
  if (snapshot.value.pathname !== "/settings") return undefined
  const parameters = new URLSearchParams(snapshot.value.search)
  if (parameters.get("section") !== "computers") return undefined
  return parameters.get("itemKind") === "computer"
    ? (parameters.get("itemId") ?? "configure")
    : "configure"
}

/**
 * The computers selection the current route presents: a computer's id, "configure"
 * for the bare computers section, or undefined outside computers.
 */
export function useOuterClientRouteComputersSelection(): string | undefined {
  const projection = useContext(OuterClientRouteProjectionContext)
  return useProjection(projection ?? absentProjection, selectComputersSelection)
}

const selectPluginsSelection = (
  snapshot: ProjectionSnapshot<typeof OuterClientRouteStateSchema>,
): string | undefined =>
  snapshot.value.pathname === "/plugins"
    ? (new URLSearchParams(snapshot.value.search).get("detailInstalledId") ??
      "marketplace")
    : undefined

/**
 * The plugins selection the current route presents: an installed plugin's
 * id, "marketplace" for the bare address, or undefined outside plugins.
 */
export function useOuterClientRoutePluginsSelection(): string | undefined {
  const projection = useContext(OuterClientRouteProjectionContext)
  return useProjection(projection ?? absentProjection, selectPluginsSelection)
}

/**
 * The settings section the current route presents, General when the address
 * names none, or undefined outside settings. The shell reads it to swap the
 * Spaces sidebar for the settings navigation.
 */
export function useOuterClientRouteSettingsSection(): string | undefined {
  const projection = useContext(OuterClientRouteProjectionContext)
  return useProjection(projection ?? absentProjection, selectSettingsSection)
}

export function useOuterClientRouteSpaceSettingsSection(): string | undefined {
  const projection = useContext(OuterClientRouteProjectionContext)
  return useProjection(projection ?? absentProjection, (snapshot) =>
    /^\/spaces\/[^/]+\/settings$/u.test(snapshot.value.pathname)
      ? (new URLSearchParams(snapshot.value.search).get("section") ?? "general")
      : undefined,
  )
}

const selectCreateFolderSpace = (
  snapshot: ProjectionSnapshot<typeof OuterClientRouteStateSchema>,
): OuterClientRouteState["space"] =>
  snapshot.value.space !== undefined &&
  /^\/spaces\/[^/]+$/u.test(snapshot.value.pathname) &&
  new URLSearchParams(snapshot.value.search).get("create") === "folder"
    ? snapshot.value.space
    : undefined

/** The Space a folder is being added to from its details, if any. */
export function useOuterClientRouteCreateFolderSpace(): OuterClientRouteState["space"] {
  const projection = useContext(OuterClientRouteProjectionContext)
  return useProjection(projection ?? absentProjection, selectCreateFolderSpace)
}

const selectAttachFolderSpace = (
  snapshot: ProjectionSnapshot<typeof OuterClientRouteStateSchema>,
): OuterClientRouteState["space"] =>
  snapshot.value.space !== undefined &&
  /^\/spaces\/[^/]+$/u.test(snapshot.value.pathname) &&
  new URLSearchParams(snapshot.value.search).get("attach") === "folder"
    ? snapshot.value.space
    : undefined

export function useOuterClientRouteAttachFolderSpace(): OuterClientRouteState["space"] {
  const projection = useContext(OuterClientRouteProjectionContext)
  return useProjection(projection ?? absentProjection, selectAttachFolderSpace)
}

const spaceRouteParameter = (
  snapshot: ProjectionSnapshot<typeof OuterClientRouteStateSchema>,
  name: string,
): string | undefined => {
  if (
    snapshot.value.space === undefined ||
    !/^\/spaces\/[^/]+$/u.test(snapshot.value.pathname)
  )
    return undefined
  const value = new URLSearchParams(snapshot.value.search).get(name)
  return value === null || value.length === 0 ? undefined : value
}

export function useOuterClientRouteSpaceView(): string | undefined {
  const projection = useContext(OuterClientRouteProjectionContext)
  return useProjection(projection ?? absentProjection, (snapshot) =>
    spaceRouteParameter(snapshot, "view"),
  )
}

export function useOuterClientRouteSpaceViewPage(): string | undefined {
  const projection = useContext(OuterClientRouteProjectionContext)
  return useProjection(projection ?? absentProjection, (snapshot) =>
    spaceRouteParameter(snapshot, "view") === undefined
      ? undefined
      : spaceRouteParameter(snapshot, "page"),
  )
}
