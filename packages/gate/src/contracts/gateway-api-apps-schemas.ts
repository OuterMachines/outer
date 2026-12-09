import { AppSpacesResultSchema } from "@outer/gate/contracts/apps"
import { gatewayApiComponentBindings } from "@outer/gate/contracts/gateway-api-schema-bindings"

export const GATEWAY_API_APPS_COMPONENT_SCHEMAS = gatewayApiComponentBindings({
  AppSpacesResult: AppSpacesResultSchema,
})
