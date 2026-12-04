import type {
  PluginVmSetupManifest,
  VmSetupTool,
} from "@outer/gate/contracts/vm-setup"

export const VM_BASE_TOOLS_UBUNTU_PACKAGES = [
  "build-essential",
  "curl",
  "ffmpeg",
  "git",
  "jq",
  "python3",
  "ripgrep",
  "unzip",
  "xz-utils",
] as const

export const VM_BASE_TOOLS_NODE_VERSION = "v24.21.0"

export const VM_BASE_TOOLS_NODE = {
  amd64: {
    url: `https://nodejs.org/dist/${VM_BASE_TOOLS_NODE_VERSION}/node-${VM_BASE_TOOLS_NODE_VERSION}-linux-x64.tar.xz`,
    sha256: "fd8e59d5a511510f6a298afb548f18c7d2b1be404d8b4a27d94fbe49f56cb2d6",
    bytes: 31_890_184,
  },
  arm64: {
    url: `https://nodejs.org/dist/${VM_BASE_TOOLS_NODE_VERSION}/node-${VM_BASE_TOOLS_NODE_VERSION}-linux-arm64.tar.xz`,
    sha256: "6ad1325edbdb5649c379b75a237147a666c95d4f9ae8d340fef2d1575d289ad2",
    bytes: 30_843_004,
  },
} as const

export const VM_BASE_TOOLS_BUN_VERSION = "1.4.4"

export const VM_BASE_TOOLS_BUN = {
  amd64: {
    url: `https://github.com/oven-sh/bun/releases/download/bun-v${VM_BASE_TOOLS_BUN_VERSION}/bun-linux-x64.zip`,
    sha256: "bf8ccbfb2b0b80159e0f9a6d15c55317add8077534dbc6130a3edb52fccb395c",
    bytes: 51_794_595,
    directory: "bun-linux-x64",
  },
  arm64: {
    url: `https://github.com/oven-sh/bun/releases/download/bun-v${VM_BASE_TOOLS_BUN_VERSION}/bun-linux-aarch64.zip`,
    sha256: "baa6bb36f51d6e58561e02bbea825038a9df454f673d6d776e8bbf86f8c7850e",
    bytes: 51_644_673,
    directory: "bun-linux-aarch64",
  },
} as const

export const VM_BASE_TOOLS_MACOS = {
  node: {
    url: `https://nodejs.org/dist/${VM_BASE_TOOLS_NODE_VERSION}/node-${VM_BASE_TOOLS_NODE_VERSION}-darwin-arm64.tar.xz`,
    sha256: "6239d4cf92d864487ec8cd3615038f7b67e7f58b77b21cd2f09ea9fbd68065fe",
  },
  bun: {
    url: `https://github.com/oven-sh/bun/releases/download/bun-v${VM_BASE_TOOLS_BUN_VERSION}/bun-darwin-aarch64.zip`,
    sha256: "c240d7f0ccb90c263a849fcdb09b7ee62630d921348ed6aafda86b9d577bc510",
    directory: "bun-darwin-aarch64",
  },
} as const

export const VM_BASE_TOOLS_INPUT_ROOT = "tools"

type VmBaseToolsArchitecture = "amd64" | "arm64"

const nodeInputPath = (architecture: VmBaseToolsArchitecture) =>
  `${VM_BASE_TOOLS_INPUT_ROOT}/${VM_BASE_TOOLS_NODE[architecture].url.split("/").at(-1)}`

const bunInputPath = (architecture: VmBaseToolsArchitecture) =>
  `${VM_BASE_TOOLS_INPUT_ROOT}/bun-${VM_BASE_TOOLS_BUN_VERSION}-${VM_BASE_TOOLS_BUN[architecture].directory}.zip`

export const vmBaseToolsArchives = (architecture: VmBaseToolsArchitecture) => [
  {
    ...VM_BASE_TOOLS_NODE[architecture],
    inputPath: nodeInputPath(architecture),
  },
  { ...VM_BASE_TOOLS_BUN[architecture], inputPath: bunInputPath(architecture) },
]

export const VM_BASE_TOOLS: ReadonlyArray<VmSetupTool> = [
  { name: "bun", path: "/usr/local/bin/bun" },
  { name: "bunx", path: "/usr/local/bin/bunx" },
  { name: "curl", path: "/usr/bin/curl" },
  { name: "ffmpeg", path: "/usr/bin/ffmpeg" },
  { name: "gcc", path: "/usr/bin/gcc" },
  { name: "git", path: "/usr/bin/git" },
  { name: "jq", path: "/usr/bin/jq" },
  { name: "make", path: "/usr/bin/make" },
  { name: "node", path: "/usr/local/bin/node" },
  { name: "python3", path: "/usr/bin/python3" },
  { name: "rg", path: "/usr/bin/rg" },
  { name: "unzip", path: "/usr/bin/unzip" },
]

const VM_BASE_TOOLS_BIN = "/opt/outer/dev-tools/bin"
const VM_BASE_TOOLS_PROFILE = "/etc/profile.d/outer-dev-tools.sh"

const vmBaseToolsLinkCommands = (rootfs: string): ReadonlyArray<string> => [
  `mkdir -p ${rootfs}${VM_BASE_TOOLS_BIN} ${rootfs}/etc/profile.d`,
  ...VM_BASE_TOOLS.flatMap((tool) => [
    `test -x ${rootfs}${tool.path}`,
    `ln -sfn ${tool.path} ${rootfs}${VM_BASE_TOOLS_BIN}/${tool.name}`,
  ]),
  `printf 'export PATH="${VM_BASE_TOOLS_BIN}:$PATH"\\n' > ${rootfs}${VM_BASE_TOOLS_PROFILE}`,
]

export const vmBaseToolsImageCommands = (input: {
  readonly inputsRoot: string
  readonly architecture: VmBaseToolsArchitecture
  readonly rootfs: string
}): ReadonlyArray<string> => [
  "mkdir -p /tmp/outer-node",
  `tar -xJf ${input.inputsRoot}/${nodeInputPath(input.architecture)} -C /tmp/outer-node --strip-components=1 --no-same-owner`,
  'for directory in bin include lib share; do mkdir -p "' +
    input.rootfs +
    '/usr/local/$directory"; cp -a "/tmp/outer-node/$directory/." "' +
    input.rootfs +
    '/usr/local/$directory/"; done',
  `cp ${input.inputsRoot}/${bunInputPath(input.architecture)} ${input.rootfs}/tmp/outer-bun.zip`,
  `chroot ${input.rootfs} unzip -p /tmp/outer-bun.zip ${VM_BASE_TOOLS_BUN[input.architecture].directory}/bun > ${input.rootfs}/usr/local/bin/bun`,
  `rm -f ${input.rootfs}/tmp/outer-bun.zip`,
  `chmod 0755 ${input.rootfs}/usr/local/bin/bun`,
  `ln -sfn bun ${input.rootfs}/usr/local/bin/bunx`,
  ...vmBaseToolsLinkCommands(input.rootfs),
]

const guestArchive = (input: {
  readonly architecture: VmBaseToolsArchitecture
  readonly machine: string
}) => {
  const node = VM_BASE_TOOLS_NODE[input.architecture]
  const bun = VM_BASE_TOOLS_BUN[input.architecture]
  return [
    `  ${input.machine})`,
    `    node_url='${node.url}'`,
    `    node_sha256='${node.sha256}'`,
    `    bun_url='${bun.url}'`,
    `    bun_sha256='${bun.sha256}'`,
    `    bun_directory='${bun.directory}'`,
    "    ;;",
  ]
}

export const vmBaseToolsGuestInstallScript = [
  "set -eu",
  "export DEBIAN_FRONTEND=noninteractive",
  'missing=""',
  `for package in ${[...VM_BASE_TOOLS_UBUNTU_PACKAGES, "ca-certificates"].join(" ")}; do`,
  `  dpkg-query -W -f='\${Status}' "$package" 2>/dev/null | grep -q 'install ok installed' || missing="$missing $package"`,
  "done",
  'if [ -n "$missing" ]; then',
  "  apt-get -o DPkg::Lock::Timeout=300 update",
  "  apt-get -o DPkg::Lock::Timeout=300 install -y --no-install-recommends $missing",
  "fi",
  'case "$(uname -m)" in',
  ...guestArchive({ architecture: "amd64", machine: "x86_64" }),
  ...guestArchive({ architecture: "arm64", machine: "aarch64" }),
  "  *)",
  `    echo "base-tools: no pinned Node and Bun for $(uname -m)." >&2`,
  "    exit 1",
  "    ;;",
  "esac",
  'work="$(mktemp -d)"',
  "trap 'rm -rf \"$work\"' EXIT",
  'curl -fsSL --proto =https --connect-timeout 30 --retry 5 --retry-all-errors -o "$work/node.tar.xz" "$node_url"',
  'printf \'%s  %s\\n\' "$node_sha256" "$work/node.tar.xz" | sha256sum -c -',
  'mkdir -p "$work/node"',
  'tar -xJf "$work/node.tar.xz" -C "$work/node" --strip-components=1 --no-same-owner',
  'for directory in bin include lib share; do mkdir -p "/usr/local/$directory"; cp -a "$work/node/$directory/." "/usr/local/$directory/"; done',
  'curl -fsSL --proto =https --connect-timeout 30 --retry 5 --retry-all-errors -o "$work/bun.zip" "$bun_url"',
  'printf \'%s  %s\\n\' "$bun_sha256" "$work/bun.zip" | sha256sum -c -',
  'unzip -p "$work/bun.zip" "$bun_directory/bun" > /usr/local/bin/bun',
  "chmod 0755 /usr/local/bin/bun",
  "ln -sfn bun /usr/local/bin/bunx",
  ...vmBaseToolsLinkCommands(""),
  "",
].join("\n")

export const vmBaseToolsVmSetup: PluginVmSetupManifest = {
  sections: [
    {
      sectionId: "base-tools",
      runsIn: "own-vms",
      script: [
        ...VM_BASE_TOOLS.map(
          (tool) =>
            `if [ ! -x '${tool.path}' ]; then echo 'base-tools: this VM image has no ${tool.name} at ${tool.path}.' >&2; exit 1; fi`,
        ),
        `. ${VM_BASE_TOOLS_PROFILE}`,
        "git --version",
        "python3 --version",
        "node --version",
        "bun --version",
        "ffmpeg -version | head -n 1",
        "",
      ].join("\n"),
      tools: VM_BASE_TOOLS,
    },
  ],
}

export const VM_BASE_TOOLS_MACOS_DEVELOPER_TOOLS = [
  "git",
  "python3",
  "clang",
  "make",
] as const

export const VM_BASE_TOOLS_MACOS_LOCAL_TOOLS = [
  "node",
  "npm",
  "bun",
  "bunx",
  "rg",
  "brew",
] as const

export const VM_BASE_TOOLS_MACOS_HOMEBREW_TOOLS = ["ffmpeg", "xz"] as const

export const VM_BASE_TOOLS_MACOS_IMAGE: ReadonlyArray<VmSetupTool> = [
  ...VM_BASE_TOOLS_MACOS_DEVELOPER_TOOLS.map((name) => ({
    name,
    path: `/usr/bin/${name}`,
  })),
  ...VM_BASE_TOOLS_MACOS_LOCAL_TOOLS.map((name) => ({
    name,
    path: `/usr/local/bin/${name}`,
  })),
  ...VM_BASE_TOOLS_MACOS_HOMEBREW_TOOLS.map((name) => ({
    name,
    path: `/opt/homebrew/bin/${name}`,
  })),
]

export const vmBaseToolsMacosVmSetup: PluginVmSetupManifest = {
  sections: [
    {
      sectionId: "base-tools",
      platform: "darwin",
      runsIn: "own-vms",
      script: [
        ...VM_BASE_TOOLS_MACOS_IMAGE.map(
          (tool) =>
            `if [ ! -x '${tool.path}' ]; then echo 'base-tools: this VM image has no ${tool.name} at ${tool.path}.' >&2; exit 1; fi`,
        ),
        "",
      ].join("\n"),
      tools: VM_BASE_TOOLS_MACOS_IMAGE,
    },
  ],
}
