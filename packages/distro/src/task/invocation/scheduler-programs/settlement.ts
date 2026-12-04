import {
  makeAttemptSettlementDecisionProgram,
  type AttemptSettlementDecisionProgramApi,
} from "@outer/invocation-kernel/scheduler/programs/settlement-decision"
import { Context as EffectContext, Layer } from "effect"

type AttemptSettlementProgramApi = AttemptSettlementDecisionProgramApi

export class AttemptSettlementProgram extends EffectContext.Service<
  AttemptSettlementProgram,
  AttemptSettlementProgramApi
>()("@outer/distro/AttemptSettlementProgram") {}

export const attemptSettlementProgramLayer = Layer.succeed(
  AttemptSettlementProgram,
  AttemptSettlementProgram.of(makeAttemptSettlementDecisionProgram()),
)
