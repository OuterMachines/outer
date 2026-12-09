import { Effect } from "effect"
import { resolveDevelopmentPlugin } from "@outer/authoring/resolve-development-plugin"
import {
  locateDevelopmentPlugin,
  watchDevelopmentPlugin,
} from "@outer/authoring/development-plugins"
import { registerDevelopmentPluginPreparer } from "@outer/distro/product-distribution"
import * as NodeCrypto from "@outer/utils/node-crypto"
import * as BunServices from "@outer/utils/bun-services"

export function registerDevelopmentPlugins() {
  registerDevelopmentPluginPreparer(
    (root) =>
      resolveDevelopmentPlugin(root).pipe(
        Effect.provide(BunServices.layer),
        Effect.provide(NodeCrypto.layer),
      ),
    (root) =>
      watchDevelopmentPlugin(root).pipe(
        Effect.provide(BunServices.layer),
        Effect.provide(NodeCrypto.layer),
      ),
    (root) =>
      locateDevelopmentPlugin(root).pipe(Effect.provide(BunServices.layer)),
  )
}
