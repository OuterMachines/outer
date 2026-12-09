import {
  canonicalJson,
  compareCanonicalText,
} from "@outer/utils/canonical-json"
import { Effect } from "effect"
import { sha256Hex } from "#outer/crypto/hash"
import type { SpaceRuntimeContext } from "#outer/task/invocation/runtime/space-runtime-context-map-contract"

function sourceAsSeenIn(
  source: SpaceRuntimeContext["pluginRuntimeSources"][number],
  spaceId: string,
) {
  if (source.pinnedIn === undefined) return source
  return {
    ...source,
    pinnedIn: source.pinnedIn.filter(
      (place) => place.account || place.spaceId === spaceId,
    ),
  }
}

function runtimeContextContent(runtimeContext: SpaceRuntimeContext) {
  return {
    domain: "space-runtime-context-content.v1",
    personId: runtimeContext.key.personId,
    spaceId: runtimeContext.key.spaceId,
    rules: runtimeContext.key.rules ?? null,
    collectiveTask: runtimeContext.key.collectiveTask ?? null,
    space: runtimeContext.space,
    spaceBindings: runtimeContext.spaceBindings,
    pluginRuntimeSources: runtimeContext.pluginRuntimeSources
      .map((source) => sourceAsSeenIn(source, runtimeContext.key.spaceId))
      .sort((left, right) =>
        compareCanonicalText(left.pluginId, right.pluginId),
      ),
    modelCatalog: runtimeContext.modelCatalog,
    internalModelCatalog: runtimeContext.internalModelCatalog,
    modelProviderMetadata: runtimeContext.modelProviderMetadata,
  }
}

const contentRevisions = new WeakMap<SpaceRuntimeContext, string>()

export function spaceRuntimeContextRevision(
  runtimeContext: SpaceRuntimeContext,
) {
  return Effect.gen(function* () {
    const known = contentRevisions.get(runtimeContext)
    if (known !== undefined) return known
    const content = yield* Effect.try(() =>
      canonicalJson(runtimeContextContent(runtimeContext)),
    )
    const revision = `sha256:${yield* sha256Hex([content])}`
    contentRevisions.set(runtimeContext, revision)
    return revision
  }).pipe(
    Effect.orElseSucceed(() =>
      canonicalJson([
        runtimeContext.key,
        runtimeContext.snapshot.diagnostics.createdAtMs,
      ]),
    ),
  )
}
