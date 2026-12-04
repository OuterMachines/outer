export function pluginRuntimeEntrypointSource(
  importPath: string,
  runtimeImportPath = "@outer/authoring/plugin-runtime",
) {
  return `import {
  createOuterPluginRuntime as createOuterPluginRuntimeForPlugin,
  extractOuterPluginCandidate,
  getOuterPluginService,
  getOuterPluginTool,
} from ${JSON.stringify(runtimeImportPath)};
import * as pluginModule from ${JSON.stringify(importPath)};

const plugin = extractOuterPluginCandidate(pluginModule);

export const getService = (serviceId) =>
  getOuterPluginService(plugin, serviceId);

export const getTool = (toolId, config) =>
  getOuterPluginTool(plugin, toolId, config);

export function createOuterPluginRuntime(callbacks = {}) {
  return createOuterPluginRuntimeForPlugin(plugin, callbacks);
}

export default createOuterPluginRuntime;
`
}
