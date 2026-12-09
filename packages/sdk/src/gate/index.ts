export * from "./client.js"
export * from "./server.js"
export * from "./transport.js"

import { OuterClient } from "./client.js"
import type { ServerOptions } from "./server.js"
import { createOuterServer } from "./server.js"

export async function createOuter(options: ServerOptions) {
  const server = await createOuterServer({
    ...options,
  })

  const client = OuterClient.make({
    baseUrl: server.url,
  })

  return {
    client,
    server,
  }
}
