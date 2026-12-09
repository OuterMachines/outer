import type { BunPlugin } from "bun"

import { outerClientStylexOptions } from "#vite"

export interface OuterClientStylexBunPluginInput {
  readonly rootDir: string
  readonly cssOutputFile: string
}

export type StylexBunPluginOptions = ReturnType<
  typeof outerClientStylexOptions
> & {
  readonly bunDevCssOutput: string
}

export interface StylexBunPluginFactory {
  (options: StylexBunPluginOptions): BunPlugin
}

export const makeOuterClientStylexBunPlugin = (
  factory: StylexBunPluginFactory,
  input: OuterClientStylexBunPluginInput,
): BunPlugin =>
  factory({
    ...outerClientStylexOptions({ rootDir: input.rootDir }),
    bunDevCssOutput: input.cssOutputFile,
  })
