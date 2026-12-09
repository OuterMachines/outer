import { fileURLToPath } from "node:url"
import {
  runRuntimeExecutableMain,
  runtimeExecutableLoadsProduct,
} from "@outer/distro/runtime-executable"

process.env.OUTER_PRODUCT_DISTRIBUTION_FILE ??= fileURLToPath(
  new URL(
    "../../../.cache/outer/prepared-products/products/outer/distribution.json",
    import.meta.url,
  ),
)
process.env.OUTER_PRODUCT_DISTRIBUTION_ROOT ??= fileURLToPath(
  new URL("../../..", import.meta.url),
)

runRuntimeExecutableMain(
  process.argv.slice(2),
  runtimeExecutableLoadsProduct()
    ? (await import("#outer-product/execution-host-boundaries"))
        .executionHostBoundaries
    : {},
)
