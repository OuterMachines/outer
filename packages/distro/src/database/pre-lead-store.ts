const preLeadCatalogs = new Set([
  "sha256:d213b8bff681c80a58dc21f5d064a369bd3a6906588a3e6756b4fdd96b02a101",
  "sha256:16b8be8c1e88b156db8e41930596cb8f8707cfc9c76b35d2d6c3a5e7c0514a38",
  "sha256:1f445c48ed0adc17cefa7a2456ec356afd492b93a805785807f781ff11450669",
  "sha256:fdfc06328c0fe06ef5228f9814fa0daafc24184adbca2bb53469827d083088ad",
  "sha256:e7531dd5938f465c64489c6e4d1fb382745de25913a5b05200fdecaace5bec45",
  "sha256:50a41f58120f46ddaea7f66b61cd083552cf6e4cc674e0739ae14465b08fd89f",
  "sha256:f9a2477d186b28d5e1a8741d7d76842f4ee6a290cb3ebdf5c337816eacc76f60",
  "sha256:197995527a20f255b36fd499297dbc5ffedcc15dd13661f69dc4cbbf4d884858",
  "sha256:6d31371c9e8491ab4a2fe4ef0acfd2b83ae3ea2e3ec34266ba9f13f71304b0eb",
  "sha256:cb9ec57e17f4f44061231df2dd4e257ebbd944857d832cad22aa2e23ac26278f",
  "sha256:9a3ab4c04d3ce9735d217dcfcf578d2f199863baca2cb822a7b8518213f4bf7e",
  "sha256:77d8068cebff4ab57e8f9606b95eb66776cc6bfdfe87d2de16eceb535f558f07",
  "sha256:4c62de414853cab64bfe080c4104b8734c03c343bb6a070bd5e38465956ba71c",
  "sha256:06a04218fd206aa40ae3e84009aa8fbdace204cbd62c617b0fcf81c9dea90254",
])

export function preLeadStoreRefusal(catalogFingerprint: string) {
  return preLeadCatalogs.has(catalogFingerprint)
    ? "This data predates the shared lead. This version of Outer cannot migrate it. Keep the original folder and backups and use your previous version to access them. To start over, use a separate empty data folder and pair your computers again."
    : undefined
}
