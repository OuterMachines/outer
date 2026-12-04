import { eslintCompatPlugin } from "@oxlint/plugins"

import { noServiceConstructorImportsRule } from "./effect/rules/no-service-constructor-imports.ts"
import { noChainedTypeAssertionsRule } from "./rules/no-chained-type-assertions.ts"
import { noConditionalEmptyObjectSpreadRule } from "./rules/no-conditional-empty-object-spread.ts"
import { noKnownValueWideningRule } from "./rules/no-known-value-widening.ts"
import { noModuleMockingRule } from "./rules/no-module-mocking.ts"
import { noObjectParametersRule } from "./rules/no-object-parameters.ts"
import { noReflectApplyRule } from "./rules/no-reflect-apply.ts"
import { noReflectGetRule } from "./rules/no-reflect-get.ts"
import { noRuntimeTypeofRule } from "./rules/no-runtime-typeof.ts"
import { noForbiddenTermInSymbolNamesRule } from "./rules/no-shape-in-symbol-names.ts"
import { noUnknownParametersRule } from "./rules/no-unknown-parameters.ts"
import { noUnknownReturnsRule } from "./rules/no-unknown-returns.ts"
import { noUnknownTypeAliasesRule } from "./rules/no-unknown-type-aliases.ts"
import { noUnsafeDictionaryTypeRule } from "./rules/no-unsafe-dictionary-type.ts"
import { noWidenThenAssertRule } from "./rules/no-widen-then-assert.ts"
import { requireSafetyCommentForTypeAssertionRule } from "./rules/require-safety-comment-for-type-assertion.ts"

/**
 * Outer's atomic anti-slop suite, used repository-wide for audits and enforced
 * without rule subsets for promoted package paths.
 *
 * Vendored from dmmulroy/anti-slop@6d538555cb151d4121ed51a27db81890eacf8ae9
 * and adapted for Outer's Effect services, Schema boundaries, and owner model.
 */
const outerAntiSlopPlugin = eslintCompatPlugin({
  meta: { name: "outer-anti-slop" },
  rules: {
    "no-chained-type-assertions": noChainedTypeAssertionsRule,
    "no-conditional-empty-object-spread": noConditionalEmptyObjectSpreadRule,
    "no-known-value-widening": noKnownValueWideningRule,
    "no-module-mocking": noModuleMockingRule,
    "no-object-parameters": noObjectParametersRule,
    "no-reflect-apply": noReflectApplyRule,
    "no-reflect-get": noReflectGetRule,
    "no-runtime-typeof": noRuntimeTypeofRule,
    "no-unsafe-dictionary-type": noUnsafeDictionaryTypeRule,
    "no-shape-in-symbol-names": noForbiddenTermInSymbolNamesRule,
    "no-service-constructor-imports": noServiceConstructorImportsRule,
    "no-unknown-parameters": noUnknownParametersRule,
    "no-unknown-returns": noUnknownReturnsRule,
    "no-unknown-type-aliases": noUnknownTypeAliasesRule,
    "no-widen-then-assert": noWidenThenAssertRule,
    "require-safety-comment-for-type-assertion":
      requireSafetyCommentForTypeAssertionRule,
  },
})

export default outerAntiSlopPlugin
