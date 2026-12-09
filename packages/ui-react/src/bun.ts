import { createStylexBunPlugin } from "@stylexjs/unplugin/bun"
import type { BunPlugin } from "bun"

import {
  type OuterClientStylexBunPluginInput,
  makeOuterClientStylexBunPlugin,
  type StylexBunPluginFactory,
} from "#internal/bun-stylex"

// SAFETY: The upstream package publishes this factory as `any`; the owned adapter pins its exact Bun plugin input and output contract once.
const stylexBunPluginFactory = createStylexBunPlugin as StylexBunPluginFactory

export const outerClientStylexBunPlugin = (
  input: OuterClientStylexBunPluginInput,
): BunPlugin => makeOuterClientStylexBunPlugin(stylexBunPluginFactory, input)
