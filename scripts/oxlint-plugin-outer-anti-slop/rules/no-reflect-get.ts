import { defineRule } from "@oxlint/plugins"

import { isGlobalReflectMethodCall } from "../shared/reflect-method.ts"
import {
  exactOwnerFiles,
  isExactOwnerFile,
} from "../shared/exact-owner-files.ts"
import { isCanonicalProxyForwarding } from "../shared/proxy-forwarding.ts"

/** Ban Reflect.get, which bypasses ordinary property access and useful type evidence. */
export const noReflectGetRule = defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow Reflect.get; use typed property access or parse dynamic input into a domain type.",
    },
    messages: {
      reflectGet:
        "Replace `Reflect.get` with typed property access or Schema decoding. Only canonical Proxy forwarding and an exact reflective-adapter owner may use it.",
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
          isGlobalReflectMethodCall(context.sourceCode, node.callee, "get") &&
          !isCanonicalProxyForwarding(node, "get")
        ) {
          context.report({ node, messageId: "reflectGet" })
        }
      },
    }
  },
})
