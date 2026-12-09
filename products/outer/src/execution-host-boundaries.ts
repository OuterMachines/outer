import { harnessBindings, onboardPlace } from "#outer-product/place-onboarding"

export const executionHostBoundaries = {
  environmentDriver: {
    webApp: (distributionRoot: string) =>
      `${distributionRoot}/products/web/dist`,
    onboarding: onboardPlace,
    harnessBindings,
  },
}
