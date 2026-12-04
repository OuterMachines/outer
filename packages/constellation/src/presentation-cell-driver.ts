import type { PlatformError } from "effect/PlatformError"
import type { PreparedPresentationCellContributionSchema } from "@outer/authoring/presentation-contribution"
import type {
  PresentationActionManifestSchema,
  PresentationActionRefusal,
} from "@outer/gate/contracts/presentation-action"
import type { PresentationPlanEntrySchema } from "@outer/gate/contracts/plugin-presentation"
import type {
  PresentationCellEffectivePolicySchema,
  PresentationCellLeaseSchema,
  PresentationCellPrincipalSchema,
  PresentationCellRefusal,
} from "@outer/services/presentation-cell"
import type { Effect, Schema, Scope } from "effect"

import { PresentationCellDriverHostBinding } from "#contracts/presentation-cell-driver"
import { drivePresentationCell as drivePresentationCellInternal } from "#internal/presentation-cell-driver"
import type * as Crypto from "@outer/utils/crypto"

export { PresentationCellDriverHostBinding }

export const drivePresentationCell = (input: {
  readonly binding: PresentationCellDriverHostBinding
  readonly preparedContribution: Schema.Codec.Encoded<
    typeof PreparedPresentationCellContributionSchema
  >
  readonly planEntry: Schema.Codec.Encoded<typeof PresentationPlanEntrySchema>
  readonly effectivePolicy: Schema.Codec.Encoded<
    typeof PresentationCellEffectivePolicySchema
  >
  readonly principal: Schema.Codec.Encoded<
    typeof PresentationCellPrincipalSchema
  >
  readonly lease: Schema.Codec.Encoded<typeof PresentationCellLeaseSchema>
  readonly actionManifest: Schema.Codec.Encoded<
    typeof PresentationActionManifestSchema
  >
}): Effect.Effect<
  void,
  PresentationCellRefusal | PresentationActionRefusal | PlatformError,
  Scope.Scope | Crypto.Crypto
> => drivePresentationCellInternal(input)
