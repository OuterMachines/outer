export type ModelDescriptorLike = {
  providerID: string
  modelID: string
}

export function getModelDescriptorKey(
  model: ModelDescriptorLike | null | undefined,
  separator = "/",
): string {
  if (!model) return ""
  return `${model.providerID}${separator}${model.modelID}`
}
