import {
  type CreationLiveSource,
  makeCreationGatewayCommand,
  makeCreationLayer,
} from "@outer/client/creation-data"
import type { ClientGatewayFetch } from "@outer/client/gateway-request"
import type { SpaceExecutionSetup } from "@outer/gate/contracts/space-messages"
import type { OuterClientSessionCatalogStore } from "@outer/client/session-catalog"
import { Effect } from "effect"

export const makeWebCreationLayer = (input: {
  readonly request: ClientGatewayFetch
  readonly live: CreationLiveSource
  readonly sessionCatalog: OuterClientSessionCatalogStore
  readonly readExecutionSettings: (
    space: string,
    models?: "all",
  ) => Promise<SpaceExecutionSetup>
}) => {
  const command = makeCreationGatewayCommand({
    request: input.request,
    readExecutionSettings: input.readExecutionSettings,
  })
  return makeCreationLayer(
    (value) => Effect.runPromise(command(value)),
    input.live,
    input.sessionCatalog,
  )
}
