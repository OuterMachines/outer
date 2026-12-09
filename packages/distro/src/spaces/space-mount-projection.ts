import {
  decodePersonalRootTreeProjection,
  SPACE_REFS_SCHEMA_VERSION,
  type PersonalRootRef,
  type PersonalRootTreeProjection,
  type SpaceMountProjectionNode,
} from "@outer/gate/contracts/space-refs"
import { ownerPrincipalRefsEqual } from "@outer/gate/contracts/owner-principal"
import { Effect, Schema } from "effect"
import type { SpaceMountRecord } from "#outer/spaces/space-mount-repository"

export class SpaceMountProjectionError extends Schema.TaggedError<SpaceMountProjectionError>()(
  "SpaceMountProjectionError",
  {
    code: Schema.Literals(["corrupt", "disconnected", "foreign_viewer"]),
    message: Schema.String,
    mountId: Schema.optional(Schema.String),
  },
) {}

function compareMounts(left: SpaceMountRecord, right: SpaceMountRecord) {
  return (
    left.position - right.position ||
    left.mount.mountRef.mountId.localeCompare(right.mount.mountRef.mountId)
  )
}

export function projectPersonalRootTree(
  rootRef: PersonalRootRef,
  mounts: ReadonlyArray<SpaceMountRecord>,
): Effect.Effect<PersonalRootTreeProjection, SpaceMountProjectionError> {
  return Effect.gen(function* () {
    const foreignMount = mounts.find(
      ({ mount }) =>
        !ownerPrincipalRefsEqual(mount.mountRef.treeOwner, rootRef.treeOwner),
    )
    if (foreignMount) {
      return yield* Effect.fail(
        new SpaceMountProjectionError({
          code: "foreign_viewer",
          message:
            "A persisted mount belongs to a different viewer-relative tree.",
          mountId: foreignMount.mount.mountRef.mountId,
        }),
      )
    }

    const byId = new Map(
      mounts.map((mount) => [mount.mount.mountRef.mountId, mount]),
    )
    if (byId.size !== mounts.length) {
      return yield* Effect.fail(
        new SpaceMountProjectionError({
          code: "corrupt",
          message: "A viewer-relative tree contains a duplicate mount id.",
        }),
      )
    }
    const root = byId.get(rootRef.rootMountRef.mountId)
    if (!root || root.mount.parentMountRef !== null) {
      return yield* Effect.fail(
        new SpaceMountProjectionError({
          code: "corrupt",
          message: "The personal root does not resolve to its top-level mount.",
          mountId: rootRef.rootMountRef.mountId,
        }),
      )
    }
    const childrenByParent = new Map<string, Array<SpaceMountRecord>>()
    for (const mount of mounts) {
      const parentId = mount.mount.parentMountRef?.mountId
      if (!parentId) continue
      const children = childrenByParent.get(parentId) ?? []
      children.push(mount)
      childrenByParent.set(parentId, children)
    }
    const visited = new Set<string>()
    const projectNode = (
      mount: SpaceMountRecord,
    ): Effect.Effect<SpaceMountProjectionNode, SpaceMountProjectionError> =>
      Effect.gen(function* () {
        const mountId = mount.mount.mountRef.mountId
        if (visited.has(mountId)) {
          return yield* Effect.fail(
            new SpaceMountProjectionError({
              code: "corrupt",
              message: "The persisted mount topology contains a cycle.",
              mountId,
            }),
          )
        }
        visited.add(mountId)
        const children = yield* Effect.forEach(
          [...(childrenByParent.get(mountId) ?? [])].sort(compareMounts),
          projectNode,
          { concurrency: 1 },
        )
        return {
          mountRef: mount.mount.mountRef,
          spaceRef: mount.mount.spaceRef,
          position: mount.position,
          presentation: mount.presentation,
          children,
        }
      })

    const projectedRoot = yield* projectNode(root)
    if (visited.size !== mounts.length) {
      const disconnected = mounts.find(
        (mount) => !visited.has(mount.mount.mountRef.mountId),
      )
      return yield* Effect.fail(
        new SpaceMountProjectionError({
          code: "disconnected",
          message: "A viewer mount is disconnected from the personal root.",
          mountId: disconnected?.mount.mountRef.mountId,
        }),
      )
    }
    return decodePersonalRootTreeProjection({
      schemaVersion: SPACE_REFS_SCHEMA_VERSION,
      rootRef,
      root: projectedRoot,
    })
  })
}
