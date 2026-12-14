import {
  ServedPortRefSchema,
  ServedPortViewSchema,
} from "@outer/gate/contracts/served-port"
import {
  ComputerLeadOrderInputSchema,
  ComputerLeadOrderResultSchema,
  ComputerLeadTakeOverInputSchema,
  ComputerLeadTakeOverResultSchema,
  ComputerOfflineInputSchema,
  ComputerOfflineResultSchema,
} from "@outer/gate/contracts/computer-lead"
import {
  ComputerContinuitySchema,
  ComputerRemoveInputSchema,
  ComputerRemoveResultSchema,
  ComputerResyncInputSchema,
  ComputerResyncResultSchema,
  ComputerPairingCodeInputSchema,
  ComputerPairingInfoSchema,
  ComputerPairingOverviewSchema,
  ComputerUpdateOuterInputSchema,
  ComputerUpdateOuterResultSchema,
} from "@outer/gate/contracts/computer-pairing"
import { gatewayApiComponentBindings } from "@outer/gate/contracts/gateway-api-schema-bindings"
import {
  OuterNamesChangeSchema,
  OuterNamesOnThisComputerSchema,
} from "@outer/gate/contracts/private-network"

export const GATEWAY_API_PEER_COMPONENT_SCHEMAS = gatewayApiComponentBindings({
  OuterNamesOnThisComputer: OuterNamesOnThisComputerSchema,
  OuterNamesChange: OuterNamesChangeSchema,
  ServedPortRef: ServedPortRefSchema,
  ServedPortView: ServedPortViewSchema,
  ComputerContinuity: ComputerContinuitySchema,
  ComputerPairingOverview: ComputerPairingOverviewSchema,
  ComputerPairingInfo: ComputerPairingInfoSchema,
  ComputerPairingCodeInput: ComputerPairingCodeInputSchema,
  ComputerRemoveInput: ComputerRemoveInputSchema,
  ComputerRemoveResult: ComputerRemoveResultSchema,
  ComputerUpdateOuterInput: ComputerUpdateOuterInputSchema,
  ComputerUpdateOuterResult: ComputerUpdateOuterResultSchema,
  ComputerResyncInput: ComputerResyncInputSchema,
  ComputerResyncResult: ComputerResyncResultSchema,
  ComputerLeadOrderInput: ComputerLeadOrderInputSchema,
  ComputerLeadOrderResult: ComputerLeadOrderResultSchema,
  ComputerLeadTakeOverInput: ComputerLeadTakeOverInputSchema,
  ComputerLeadTakeOverResult: ComputerLeadTakeOverResultSchema,
  ComputerOfflineInput: ComputerOfflineInputSchema,
  ComputerOfflineResult: ComputerOfflineResultSchema,
})
