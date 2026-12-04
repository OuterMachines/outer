import type { Effect } from "effect"
import * as EffectContext from "effect/Context"

import type {
  EvidenceSearchProtocolError,
  EvidenceSearchRankRequest,
  EvidenceSearchRankResponse,
} from "./types.js"

export interface RuntimeEvidenceSearchProviderServiceApi {
  readonly rank: (
    input: EvidenceSearchRankRequest,
  ) => Effect.Effect<EvidenceSearchRankResponse, EvidenceSearchProtocolError>
}

export class RuntimeEvidenceSearchProviderService extends EffectContext.Service<
  RuntimeEvidenceSearchProviderService,
  RuntimeEvidenceSearchProviderServiceApi
>()("@outer/RuntimeEvidenceSearchProviderService") {}
