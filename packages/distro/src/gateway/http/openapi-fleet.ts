import {
  AppConnectionSchema,
  AppPairRequestSchema,
} from "@outer/gate/contracts/apps"
import {
  FleetPairingDeliverySchema,
  FleetPairingTrustPresentationSchema,
} from "@outer/gate/contracts/fleet-pairing"
import {
  GATEWAY_API_ENVELOPE_RESPONSE_COMPONENT_SCHEMAS,
  GATEWAY_API_NAMED_INPUT_COMPONENT_SCHEMAS,
} from "@outer/gate/contracts/gateway-api-operation-schemas"
import { FleetDevicePublicKeySchema } from "@outer/gate/contracts/fleet-authority"
import { GatewayJsonObjectSchema } from "@outer/gate/contracts/common"
import { Effect, Schema } from "effect"
import {
  FLEET_VIRTUAL_ENDPOINT_PRODUCTION_ROUTES,
  FLEET_VIRTUAL_ENDPOINT_ROUTE_CLASSIFICATIONS,
} from "@outer/gate/contracts/fleet-app-route"

export const fleetOpenApiSchemas = {
  AppPairCreateBody:
    GATEWAY_API_NAMED_INPUT_COMPONENT_SCHEMAS.AppPairCreateBody,
  GatewayAppPairRequest: AppPairRequestSchema,
  GatewayAppPairCreate:
    GATEWAY_API_ENVELOPE_RESPONSE_COMPONENT_SCHEMAS.GatewayAppPairCreate,
  FleetPairingDelivery: FleetPairingDeliverySchema,
  FleetDevicePublicKey: FleetDevicePublicKeySchema,
  FleetPairingTrustPresentation: FleetPairingTrustPresentationSchema,
  GatewayAppConnection: AppConnectionSchema,
  GatewayAppCurrentConnection:
    GATEWAY_API_ENVELOPE_RESPONSE_COMPONENT_SCHEMAS.GatewayAppCurrentConnection,
}

const schemaRef = (name: keyof typeof fleetOpenApiSchemas) => ({
  $ref: `#/components/schemas/${name}`,
})

const jsonBody = (name: keyof typeof fleetOpenApiSchemas) => ({
  required: true,
  content: { "application/json": { schema: schemaRef(name) } },
})

const response = (name: keyof typeof fleetOpenApiSchemas) => ({
  description: name,
  content: { "application/json": { schema: schemaRef(name) } },
})

export const fleetPairingOpenApiPaths = {
  "/gateway/v1/apps/pair": {
    post: {
      tags: ["paired apps"],
      operationId: "apps.pair.create",
      summary: "Pair a device-key-bound app with a one-time code",
      description:
        "Send the code the person made with Connect a device. The app is admitted at once and the answer carries its signed delivery: the grant, roster, trust presentation and local token. The token is handed out only in this answer; the caller keeps it with its private device key.",
      security: [],
      requestBody: jsonBody("AppPairCreateBody"),
      responses: {
        "201": response("GatewayAppPairCreate"),
        "400": { description: "Invalid pairing request or missing code" },
        "403": { description: "The code is not right" },
        "409": {
          description:
            "The code was used, expired, replaced, spent or made for a computer, or the device key belongs to a revoked connection",
          content: {
            "application/json": {
              schema: { $ref: "#/components/schemas/OuterConflictError" },
            },
          },
        },
        "429": { description: "Pairing request limit exceeded" },
        "503": {
          description:
            "This computer is still joining the account, or the computer holding the person's key is unreachable",
        },
      },
    },
  },
}

export function fleetOpenApiPaths(input: unknown) {
  return Effect.gen(function* () {
    const decoded = yield* Schema.decodeUnknownEffect(GatewayJsonObjectSchema)(
      input,
    )
    const paths = { ...decoded }
    for (const route of FLEET_VIRTUAL_ENDPOINT_PRODUCTION_ROUTES) {
      if (!route.documentedInOpenApi || paths[route.pathTemplate] === undefined)
        continue
      const classification = FLEET_VIRTUAL_ENDPOINT_ROUTE_CLASSIFICATIONS.find(
        (entry) => entry.operationId === route.operationId,
      )
      const item = yield* Schema.decodeUnknownEffect(GatewayJsonObjectSchema)(
        paths[route.pathTemplate],
      )
      const method = route.method.toLowerCase()
      const operation = yield* Schema.decodeUnknownEffect(
        GatewayJsonObjectSchema,
      )(item[method])
      paths[route.pathTemplate] = {
        ...item,
        [method]: {
          ...operation,
          "x-outer-fleet-route": yield* Schema.decodeUnknownEffect(
            GatewayJsonObjectSchema,
          )(classification),
        },
      }
    }
    return paths
  })
}
