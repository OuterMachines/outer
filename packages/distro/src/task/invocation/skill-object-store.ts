import {
  makeFileObjectStore,
  ObjectStoreService,
} from "@outer/services/object-store"
import { BunFileSystem, BunPath } from "@effect/platform-bun"
import { Effect, Layer } from "effect"
import { Path } from "effect/Path"
import { outerRuntimeRoots } from "#outer/runtime/storage-roots"

const SKILL_OBJECT_NAMESPACE = "skills"

function skillObjectStoreLayer() {
  return Layer.effect(
    ObjectStoreService,
    Effect.gen(function* () {
      const path = yield* Path
      const roots = outerRuntimeRoots(path)
      return yield* makeFileObjectStore({
        root: path.join(roots.dataRoot, "object-store"),
        workspaceRoots: [roots.workspacesRoot],
      })
    }),
  ).pipe(Layer.provide(BunFileSystem.layer), Layer.provide(BunPath.layer))
}

export function putSkillObjectBytes(input: {
  readonly bytes: Uint8Array
  readonly mediaType: string
}) {
  return Effect.flatMap(ObjectStoreService, (objects) =>
    objects.putBytes({
      namespace: SKILL_OBJECT_NAMESPACE,
      content: new Uint8Array(input.bytes),
      mediaType: input.mediaType,
    }),
  ).pipe(Effect.provide(skillObjectStoreLayer()))
}

export function readSkillObjectBytes(contentAddress: string) {
  return Effect.flatMap(ObjectStoreService, (objects) =>
    objects.getBytes({ namespace: SKILL_OBJECT_NAMESPACE, contentAddress }),
  ).pipe(Effect.provide(skillObjectStoreLayer()))
}
