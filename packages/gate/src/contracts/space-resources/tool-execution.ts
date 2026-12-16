import { ManagedMcpServerToolSchema } from "@outer/gate/contracts/mcp"
import { Schema } from "effect"
import { DeclaredJobRequirementsSchema } from "#space-resources/jobs.js"
import { JobToolFilesSchema } from "#space-resources/tool-workload.js"

const fields = DeclaredJobRequirementsSchema.fields
export const ToolExecutionPolicySchema = Schema.Struct({
  mode: Schema.Literals(["current", "hosted", "pinned", "distributed"]),
  residency: Schema.Literals(["local", "fleet", "external"]),
  network: Schema.Literals(["locked", "brokered", "inherit"]),
  require: Schema.optionalKey(fields.require),
  prefer: Schema.optionalKey(fields.prefer),
  resources: Schema.optionalKey(
    Schema.Struct({
      cpuMillis: Schema.optionalKey(
        fields.policy.fields.resources.fields.cpuMillis,
      ),
      memoryBytes: Schema.optionalKey(
        fields.policy.fields.resources.fields.memoryBytes,
      ),
    }),
  ),
}).check(
  Schema.makeFilter((policy) => {
    if (policy.mode === "distributed" && policy.network === "inherit")
      return "An independent job must declare its network requirement."
    if (policy.mode !== "distributed" && policy.network !== "inherit")
      return "A native tool must use its host's network permissions."
    if (policy.residency === "external" && policy.network !== "brokered")
      return "External processing requires brokered network access."
    if (policy.resources && Object.keys(policy.resources).length === 0)
      return "A reservation needs CPU or memory."
    const gpu = policy.require?.accelerator
    if (gpu && !policy.require?.devices?.includes(gpu.device))
      return "A required GPU must also appear in devices."
    return undefined
  }),
)
export type ToolExecutionPolicy = typeof ToolExecutionPolicySchema.Type

export const ServiceExecutionPolicySchema = Schema.Struct({
  ...ToolExecutionPolicySchema.fields,
  serverId: Schema.optionalKey(Schema.NonEmptyString),
}).check(
  Schema.makeFilter((policy) => {
    const brokeredService =
      policy.mode === "hosted" &&
      policy.residency === "external" &&
      policy.network === "brokered" &&
      !policy.require &&
      !policy.prefer &&
      !policy.resources
    if (!brokeredService && !Schema.is(ToolExecutionPolicySchema)(policy))
      return "The service's execution policy is invalid."
    if ((policy.mode === "distributed") !== (policy.serverId !== undefined))
      return "A distributed service names the managed server that implements the tool."
    return undefined
  }),
)
export type ServiceExecutionPolicy = typeof ServiceExecutionPolicySchema.Type

const toolFields = Schema.Struct({
  ...ToolExecutionPolicySchema.fields,
  files: Schema.optionalKey(JobToolFilesSchema),
  effects: Schema.Literals(["read_only", "staged", "external"]),
  retry: Schema.Literals(["idempotent", "reconcile"]),
  provider: Schema.optionalKey(
    Schema.Literals(["transcription_service", "image_service"]),
  ),
}).check(
  Schema.makeFilter((execution) => {
    if (!Schema.is(ToolExecutionPolicySchema)(execution))
      return "The tool's execution policy is invalid."
    if (execution.effects === "external" && execution.retry !== "reconcile")
      return "Reconcile external effects before retry."
    const outputs = Object.values(execution.files ?? {}).some(
      (file) => file.direction === "output",
    )
    if (outputs !== (execution.effects === "staged"))
      return "A staged tool must declare its output files."
    if (execution.files && execution.mode !== "distributed")
      return "Only independent tools accept declared job files."
    if (
      execution.mode !== "distributed" &&
      (execution.provider ||
        execution.require ||
        execution.resources ||
        execution.effects === "external")
    )
      return "A native tool cannot request independent placement, a provider or external processing."
    return undefined
  }),
)

export const ManagedMcpToolDescriptorSchema = Schema.Struct({
  ...ManagedMcpServerToolSchema.fields,
  execution: Schema.optionalKey(toolFields),
}).check(
  Schema.makeFilter((tool) => {
    if (!tool.execution) return undefined
    const { provider, files, effects } = tool.execution
    if (
      (provider === "transcription_service") !==
        (tool.transcription === true) ||
      (provider === "image_service") !== (tool.image === true)
    )
      return "The selected service must match the tool's service declaration."
    if (effects !== "read_only" && tool.annotations?.readOnlyHint === true)
      return "A tool that acts cannot advertise itself as read-only."
    const properties = tool.inputSchema.properties
    if (
      files &&
      Object.keys(files).some(
        (key) =>
          typeof properties !== "object" ||
          properties === null ||
          !Object.hasOwn(properties, key),
      )
    )
      return "Declare each tool file in the input schema."
    return undefined
  }),
)
export type ManagedMcpToolDescriptor =
  typeof ManagedMcpToolDescriptorSchema.Type
