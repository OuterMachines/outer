import type {
  ProductReadFamilyCatalogConstructor,
  ProductReadFamilyDependencyConstructor,
  ProductReadFamilyDefinitionConstructor,
} from "#contracts/product-read-family"
import {
  makeProductReadFamilyCatalog,
  makeProductReadFamilyDependency,
  makeProductReadFamilyDefinition,
} from "#internal/product-read-family-definition"

export interface ProductReadFamilyNamespace {
  readonly define: ProductReadFamilyDefinitionConstructor
}

export interface ProductReadFamilyCatalogNamespace {
  readonly make: ProductReadFamilyCatalogConstructor
}

export const ProductReadFamily: ProductReadFamilyNamespace = {
  define: makeProductReadFamilyDefinition,
}

export const ProductReadFamilyDependency: ProductReadFamilyDependencyConstructor =
  makeProductReadFamilyDependency

export const ProductReadFamilyCatalog: ProductReadFamilyCatalogNamespace = {
  make: makeProductReadFamilyCatalog,
}
