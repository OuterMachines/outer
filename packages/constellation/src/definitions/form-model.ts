import type { FormModelDefinitionConstructor } from "#contracts/form-model"
import { makeFormModelDefinition } from "#internal/form-model-definition"

interface FormModelNamespace {
  readonly define: FormModelDefinitionConstructor
}

export const FormModel: FormModelNamespace = {
  define: makeFormModelDefinition,
}
