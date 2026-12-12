import { fileURLToPath } from "node:url"
import { runRuntimeExecutableMain } from "@outer/distro/runtime-executable"

const argv = process.argv.slice(2)
if (argv[0] !== "internal") {
  process.env.OUTER_PRODUCT_DISTRIBUTION_FILE ??= fileURLToPath(
    new URL(
      "../../../.cache/outer/prepared-products/products/outer/distribution.json",
      import.meta.url,
    ),
  )
  process.env.OUTER_PRODUCT_DISTRIBUTION_ROOT ??= fileURLToPath(
    new URL("../../..", import.meta.url),
  )
}

runRuntimeExecutableMain(
  argv,
  argv[0] !== "internal"
    ? (await import("#outer-product/execution-host-boundaries"))
        .executionHostBoundaries
    : {},
)
