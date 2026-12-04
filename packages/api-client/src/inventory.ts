import { canonicalJson } from "@outer/utils/canonical-json"
import {
  gatewayApiOperation,
  isGatewayApiOperationId,
} from "@outer/gate/contracts/gateway-api-operations"
import { Effect, Schema } from "effect"
import { ApiInventorySchema, type ApiInventory } from "#api-client/contracts"
import { apiClientError } from "#api-client/errors"
import generated from "#api-inventory" with { type: "json" }
import * as Crypto from "@outer/utils/crypto"
import * as Hex from "effect/encoding/Hex"

export const apiInventory =
  Schema.decodeUnknownSync(ApiInventorySchema)(generated)

const inventoryDigests = new WeakMap<ApiInventory, string>()

export function apiInventoryDigest(inventory: ApiInventory) {
  return Effect.gen(function* () {
    const known = inventoryDigests.get(inventory)
    if (known !== undefined) return known
    const crypto = yield* Crypto.Crypto
    const digest = yield* crypto.digest(
      "SHA-256",
      new TextEncoder().encode(canonicalJson(inventory)),
    )
    const named = `sha256:${Hex.encode(digest)}`
    inventoryDigests.set(inventory, named)
    return named
  })
}

export function apiOperation(id: string) {
  const metadata = apiInventory.operations.find(
    (operation) => operation.operationId === id,
  )
  if (!metadata || !isGatewayApiOperationId(id))
    return Effect.fail(
      apiClientError(
        "operation_unavailable",
        "The operation is not available in this client inventory.",
      ),
    )
  return Effect.succeed({ contract: gatewayApiOperation(id), metadata })
}

export function describeApiOperation(id: string) {
  return Effect.gen(function* () {
    const operation = yield* apiOperation(id)
    return { ...operation, components: apiInventory.components }
  })
}
