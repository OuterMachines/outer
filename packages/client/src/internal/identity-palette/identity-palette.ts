import { Schema } from "effect"
import {
  OUTER_IDENTITY_PALETTE,
  type OuterIdentityColorId,
} from "@outer/gate/contracts/identity-palette"

export {
  OUTER_DEFAULT_IDENTITY_COLOR_ID,
  OUTER_IDENTITY_PALETTE,
  type OuterIdentityColorId,
} from "@outer/gate/contracts/identity-palette"

export const OuterIdentityColorIdSchema = Schema.Literals(
  OUTER_IDENTITY_PALETTE.map((entry) => entry.id),
)

const valuesById: ReadonlyMap<string, string> = new Map(
  OUTER_IDENTITY_PALETTE.map((entry) => [entry.id, entry.value]),
)

/** The CSS color for a palette id, or undefined when no color was chosen. */
export const identityColorValue = (
  id: OuterIdentityColorId | undefined,
): string | undefined => (id === undefined ? undefined : valuesById.get(id))
