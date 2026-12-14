import { createHash } from "node:crypto"
import { Schema } from "effect"

const digest = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/u))
export const CryoModuleIdentitySchema = Schema.Struct({
  format: Schema.Literal("cryo.esm.v1"),
  entry: Schema.String,
  compiler: Schema.String,
  sourceSha256: digest,
  graphSha256: digest,
  hostSha256: digest,
})
export type CryoModuleIdentity = typeof CryoModuleIdentitySchema.Type
export const CryoModulePlanSchema = Schema.Struct({
  identity: CryoModuleIdentitySchema,
  modules: Schema.Array(
    Schema.Struct({ name: Schema.String, source: Schema.String }),
  ),
  launcher: Schema.String,
})
export type CryoModulePlan = typeof CryoModulePlanSchema.Type

export function moduleDigest(value: readonly unknown[]): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex")
}

export function graphDigest(
  plan: Omit<CryoModulePlan, "identity"> & {
    identity: Omit<CryoModuleIdentity, "graphSha256">
  },
) {
  const { format, entry, compiler, hostSha256 } = plan.identity
  return moduleDigest([
    format,
    entry,
    compiler,
    hostSha256,
    plan.identity.sourceSha256,
    plan.modules.map((m) => [m.name, m.source]),
    plan.launcher,
  ])
}

export function validateModulePlan(plan: CryoModulePlan) {
  const names = new Set<string>()
  let size = Buffer.byteLength(plan.launcher)
  if (!plan.modules.length || plan.modules.length > 24 || size > 512 * 1024)
    throw new RangeError("Cryo module graph exceeds its limits")
  for (const { name, source } of plan.modules) {
    if (
      !name ||
      name.includes("\0") ||
      name === "cryo:entry" ||
      Buffer.byteLength(name) >= 256 ||
      names.has(name)
    )
      throw new TypeError("Invalid or duplicate Cryo module name")
    names.add(name)
    size += Buffer.byteLength(source)
    if (size > 1024 * 1024)
      throw new RangeError("Compiled module graph exceeds 1 MiB")
  }
  if (
    !names.has(plan.identity.entry) ||
    plan.identity.format !== "cryo.esm.v1" ||
    graphDigest(plan) !== plan.identity.graphSha256
  )
    throw new TypeError("Cryo module graph mismatch")
}
