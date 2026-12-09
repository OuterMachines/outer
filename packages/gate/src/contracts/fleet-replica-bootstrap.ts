import { Schema } from "effect"
import { SpaceTimestampSchema } from "@outer/gate/contracts/folder-space"
import { FleetCertifiedComputerAuthorIdentitySchema } from "@outer/gate/contracts/fleet-roster"
import {
  FleetFactEnvelopeSchema,
  FleetFactFrontierSchema,
} from "@outer/gate/contracts/fleet-fact"
import { KEPT_EXACT_CONTRACT_BODY } from "@outer/gate/contracts/contract-rule"

export const FleetReplicaBootstrapFactSchema = Schema.Struct({
  envelope: FleetFactEnvelopeSchema,
  frontier: FleetFactFrontierSchema,
  certifiedAuthor: FleetCertifiedComputerAuthorIdentitySchema,
  admittedAt: SpaceTimestampSchema,
}).annotate(KEPT_EXACT_CONTRACT_BODY)
