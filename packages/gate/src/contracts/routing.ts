import { Schema } from "effect"
import { GatewayCallableConsequenceSchema } from "./common.js"

export const CallableConsequenceSchema = GatewayCallableConsequenceSchema
export type CallableConsequence = Schema.Schema.Type<
  typeof CallableConsequenceSchema
>
