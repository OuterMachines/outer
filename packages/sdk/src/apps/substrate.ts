import { loadGatewayPointer } from "@outer/gate/substrate"
import type { OuterGatewayPointer } from "#types.js"

/**
 * Construct a Node/Bun-only pointer over the Gateway substrate document.
 *
 * This explicit subpath keeps filesystem-backed discovery outside the general
 * `@outer/sdk/apps` graph consumed by browser and React Native paired clients.
 */
export function makeSubstrateGatewayPointer(options: {
  readonly root: string
}): OuterGatewayPointer {
  return {
    resolve: async () => {
      const document = await loadGatewayPointer(options.root)
      return document?.readiness === "ready" ? document.url : null
    },
  }
}
