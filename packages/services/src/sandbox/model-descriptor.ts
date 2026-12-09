import { getModelDescriptorKey } from "@outer/utils"
import { Schema } from "effect"
import type { SandboxModelDescriptor } from "./protocol.js"

const SandboxModelDescriptorSchema = Schema.Struct({
  providerID: Schema.String,
  modelID: Schema.String,
})
const isSandboxModelDescriptor = Schema.is(SandboxModelDescriptorSchema)

function normalizeNonEmptyToken(value: string, field: string): string {
  const normalized = value.trim()
  if (!normalized) {
    throw new Error(`${field} is required.`)
  }
  if (/\s/.test(normalized)) {
    throw new Error(`${field} must not contain whitespace.`)
  }
  return normalized
}

export function normalizeProviderID(providerID: string): string {
  return normalizeNonEmptyToken(providerID.toLowerCase(), "Provider id")
}

export function normalizeModelID(modelID: string): string {
  return normalizeNonEmptyToken(modelID, "Model id")
}

export function isModelDescriptor<Value>(
  value: Value,
): value is Value & SandboxModelDescriptor {
  return isSandboxModelDescriptor(value)
}

export function normalizeModelDescriptor(
  value: string | SandboxModelDescriptor,
): SandboxModelDescriptor {
  if (typeof value === "string") {
    const trimmed = normalizeNonEmptyToken(value, "Model descriptor")
    const slashIndex = trimmed.indexOf("/")
    if (slashIndex === -1) {
      throw new Error(
        "Model descriptor must include an explicit provider id as provider/model.",
      )
    }

    return {
      providerID: normalizeProviderID(trimmed.slice(0, slashIndex)),
      modelID: normalizeModelID(trimmed.slice(slashIndex + 1)),
    }
  }

  return {
    providerID: normalizeProviderID(value.providerID),
    modelID: normalizeModelID(value.modelID),
  }
}

export function normalizeOptionalModelDescriptor(
  value: string | SandboxModelDescriptor | null | undefined,
): SandboxModelDescriptor | undefined {
  if (value === null || value === undefined) {
    return undefined
  }

  return normalizeModelDescriptor(value)
}

export function formatModelDescriptor(value: SandboxModelDescriptor): string {
  return getModelDescriptorKey({
    providerID: normalizeProviderID(value.providerID),
    modelID: normalizeModelID(value.modelID),
  })
}

export function modelDescriptorKey(value: SandboxModelDescriptor): string {
  return formatModelDescriptor(value).toLowerCase()
}

export function isModelDescriptorEqual(
  left: SandboxModelDescriptor | null | undefined,
  right: SandboxModelDescriptor | null | undefined,
): boolean {
  if (!left || !right) return left === right
  return modelDescriptorKey(left) === modelDescriptorKey(right)
}
