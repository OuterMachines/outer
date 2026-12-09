import { Protocol } from "../protocol/index.js"
import {
  RuntimeEvidenceSearchProviderService,
  type RuntimeEvidenceSearchProviderServiceApi,
} from "./service.js"
import {
  EVIDENCE_SEARCH_PROTOCOL_VERSION,
  EvidenceSearchProviderSettingsSchema,
  EvidenceSearchRankRequestSchema,
  EvidenceSearchRankResponseSchema,
} from "./types.js"

export const EVIDENCE_SEARCH_PROTOCOL_ID = "outer.evidence-search" as const

export const EvidenceSearchProtocol = Protocol.make({
  id: EVIDENCE_SEARCH_PROTOCOL_ID,
  version: EVIDENCE_SEARCH_PROTOCOL_VERSION,
  summary:
    "Ranks search candidates read from the Journal and Task state by keyword match and recency.",
  operations: {
    rank: {
      summary: "Score each candidate for the query and name its excerpts.",
      request: EvidenceSearchRankRequestSchema,
      response: EvidenceSearchRankResponseSchema,
    },
  },
  settings: EvidenceSearchProviderSettingsSchema,
  runtimeService: RuntimeEvidenceSearchProviderService,
  authority: [],
})

export {
  RuntimeEvidenceSearchProviderService,
  type RuntimeEvidenceSearchProviderServiceApi,
}
