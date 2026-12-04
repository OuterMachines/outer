import { runtimeExecutableLoadsProduct } from "@outer/distro/runtime-executable"

if (runtimeExecutableLoadsProduct()) {
  const { registerDevelopmentPlugins } =
    await import("#outer-product/development-plugin-preparer")
  registerDevelopmentPlugins()
}

await import("#outer-product/entrypoint")
