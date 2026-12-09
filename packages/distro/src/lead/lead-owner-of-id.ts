import { LeadOwnerSchema } from "@outer/gate/contracts/lead"
import { Schema } from "effect"

const decodeOwner = Schema.decodeUnknownOption(LeadOwnerSchema)

export const leadOwnerOfId = (id: string) =>
  decodeOwner(
    id.startsWith("col_")
      ? { kind: "collective", collectiveContextId: id }
      : { kind: "context_identity", contextIdentityId: id },
  )
