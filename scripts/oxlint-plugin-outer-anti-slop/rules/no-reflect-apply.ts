import { defineRule } from "@oxlint/plugins"

import { isGlobalReflectMethodCall } from "../shared/reflect-method.ts"
import {
  exactOwnerFiles,
  isExactOwnerFile,
} from "../shared/exact-owner-files.ts"
import { isCanonicalProxyForwarding } from "../shared/proxy-forwarding.ts"

/** Ban Reflect.apply, which bypasses ordinary typed function calls. */
export const noReflectApplyRule = defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow Reflect.apply; call typed functions directly or model dynamic dispatch behind an interface.",
    },
    messages: {
      reflectApply:
        "Replace `Reflect.apply` with a typed call or owned adapter. Only canonical Proxy forwarding and an exact JavaScript-interop owner may use it.",
    },
    schema: [
      {
        type: "object",
        properties: {
          allowedFiles: { type: "array", items: { type: "string" } },
        },
        additionalProperties: false,
      },
    ],
  },
  create(context) {
    const allowedFiles = exactOwnerFiles(context.options)
    if (isExactOwnerFile(context.filename, allowedFiles)) return {}

    return {
      CallExpression(node) {
        if (
          node.callee.type === "Super" ||
          node.callee.type === "V8IntrinsicExpression"
        )
          return
        if (
          isGlobalReflectMethodCall(context.sourceCode, node.callee, "apply") &&
          !isCanonicalProxyForwarding(node, "apply")
        ) {
          context.report({ node, messageId: "reflectApply" })
        }
      },
    }
  },
})
