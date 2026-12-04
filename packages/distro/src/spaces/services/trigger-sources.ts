import { Effect } from "effect"
import {
  HOST_SOURCE_PUBLISHER,
  preparedHostSources,
} from "#outer/ingress/host-sources"
import { loadedPluginCopies } from "#outer/plugins/loaded-plugins-service"
import { compileStaticTriggerSourceCatalog } from "#outer/spaces/services/trigger-source-catalog"

export function staticPreparedTriggerSourceCatalog() {
  return Effect.gen(function* () {
    const installed = (yield* loadedPluginCopies).map(
      (plugin) => plugin.artifact,
    )
    return yield* compileStaticTriggerSourceCatalog({
      installed,
      installable: [],
      host: [
        {
          hostId: HOST_SOURCE_PUBLISHER,
          prepared: yield* preparedHostSources,
        },
      ],
    })
  })
}
