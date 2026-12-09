const retryableFailureClass = "provider_transient"

const rawReactLifecycleHooks = new Set([
  "useEffect",
  "useEffectEvent",
  "useInsertionEffect",
  "useLayoutEffect",
  "useSyncExternalStore",
])

function staticName(node) {
  if (node?.type === "Identifier") return node.name
  if (node?.type === "Literal" || node?.type === "StringLiteral") {
    return typeof node.value === "string" ? node.value : undefined
  }
  return undefined
}

function isReactSource(node) {
  return staticName(node) === "react"
}

function isReactDomSource(node) {
  const source =
    staticName(node) ??
    (node?.type === "TSLiteralType" ? staticName(node.literal) : undefined)
  return source === "react-dom" || source?.startsWith("react-dom/")
}

function isRetryableFailureClass(node) {
  return (
    (node.type === "Literal" || node.type === "StringLiteral") &&
    node.value === retryableFailureClass
  )
}

const noRestatedRetryPolicy = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Require consumers to read the settlement retry predicate instead of restating it.",
    },
    messages: {
      restated:
        "Retry policy is imported, never restated: read failureAllowsDirectRetry from @outer/settlement instead of comparing a failure class against the provider_transient literal.",
    },
    schema: [],
  },
  create(context) {
    return {
      BinaryExpression(node) {
        if (!["===", "!==", "==", "!="].includes(node.operator)) return
        if (
          !isRetryableFailureClass(node.left) &&
          !isRetryableFailureClass(node.right)
        ) {
          return
        }
        context.report({ node, messageId: "restated" })
      },
    }
  },
}

const noRawReactLifecycleImports = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Keep raw React lifecycle imports out of feature production modules.",
    },
    messages: {
      rawLifecycleImport:
        "Raw React lifecycle hooks are not feature-module authority; use an admitted framework or renderer adapter.",
      rawLifecycleExport:
        "Feature modules must not re-export raw React lifecycle hooks.",
      reactDefaultImport:
        "Feature modules must not import the React default namespace because it exposes raw lifecycle hooks.",
      reactDefaultExport:
        "Feature modules must not re-export the React default namespace because it exposes raw lifecycle hooks.",
      reactNamespaceImport:
        "Feature modules must not import the React namespace because it exposes raw lifecycle hooks.",
      reactNamespaceExport:
        "Feature modules must not re-export the React namespace because it exposes raw lifecycle hooks.",
    },
    schema: [],
  },
  create(context) {
    return {
      ImportDeclaration(node) {
        if (!isReactSource(node.source)) return
        for (const specifier of node.specifiers) {
          if (specifier.type === "ImportDefaultSpecifier") {
            context.report({
              node: specifier,
              messageId: "reactDefaultImport",
            })
            continue
          }
          if (specifier.type === "ImportNamespaceSpecifier") {
            context.report({
              node: specifier,
              messageId: "reactNamespaceImport",
            })
            continue
          }
          if (
            specifier.type === "ImportSpecifier" &&
            rawReactLifecycleHooks.has(staticName(specifier.imported))
          ) {
            context.report({
              node: specifier,
              messageId: "rawLifecycleImport",
            })
          }
        }
      },
      ExportNamedDeclaration(node) {
        if (!isReactSource(node.source)) return
        for (const specifier of node.specifiers) {
          if (
            specifier.type === "ExportSpecifier" &&
            staticName(specifier.local) === "default"
          ) {
            context.report({
              node: specifier,
              messageId: "reactDefaultExport",
            })
            continue
          }
          if (specifier.type === "ExportNamespaceSpecifier") {
            context.report({
              node: specifier,
              messageId: "reactNamespaceExport",
            })
            continue
          }
          if (
            specifier.type === "ExportSpecifier" &&
            rawReactLifecycleHooks.has(staticName(specifier.local))
          ) {
            context.report({
              node: specifier,
              messageId: "rawLifecycleExport",
            })
          }
        }
      },
      ExportAllDeclaration(node) {
        if (!isReactSource(node.source)) return
        context.report({ node, messageId: "reactNamespaceExport" })
      },
    }
  },
}

const noUnownedReactDomImports = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Require React DOM imports to stay inside the configured physical-adapter owner.",
    },
    messages: {
      unowned:
        "React DOM imports are physical-adapter authority; consume the package’s manifest-recorded mount adapter instead of importing React DOM from feature code.",
    },
    schema: [],
  },
  create(context) {
    const inspect = (node, source) => {
      if (isReactDomSource(source)) {
        context.report({ node, messageId: "unowned" })
      }
    }

    return {
      ImportDeclaration(node) {
        inspect(node, node.source)
      },
      ExportNamedDeclaration(node) {
        inspect(node, node.source)
      },
      ExportAllDeclaration(node) {
        inspect(node, node.source)
      },
      ImportExpression(node) {
        inspect(node, node.source)
      },
      TSImportEqualsDeclaration(node) {
        inspect(node, node.moduleReference?.expression)
      },
      TSImportType(node) {
        inspect(node, node.source)
      },
    }
  },
}

export default {
  meta: {
    name: "outer",
  },
  rules: {
    "no-raw-react-lifecycle-imports": noRawReactLifecycleImports,
    "no-restated-retry-policy": noRestatedRetryPolicy,
    "no-unowned-react-dom-imports": noUnownedReactDomImports,
  },
}
