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

export const VM_BASE_TOOLS_BUN_VERSION = "1.4.5"

export const VM_BASE_TOOLS_BUN = {
  amd64: {
    url: `https://github.com/oven-sh/bun/releases/download/bun-v${VM_BASE_TOOLS_BUN_VERSION}/bun-linux-x64.zip`,
    sha256: "94559b3b528995a49452f9f2404cec74f2efd7d06e0a000a8cd214b02c3666eb",
    bytes: 51_336_055,
    directory: "bun-linux-x64",
  },
  arm64: {
    url: `https://github.com/oven-sh/bun/releases/download/bun-v${VM_BASE_TOOLS_BUN_VERSION}/bun-linux-aarch64.zip`,
    sha256: "18656a3bf0ea5641f5796ae4213b75255579a70a0fded2f337933785568cdf84",
    bytes: 51_133_631,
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
    sha256: "b5d6bc2e13caf14e57c89661e89efd073ff16165b41bfe43882616410609cd10",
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

const guestArchives = (input: {
  readonly architecture: VmBaseToolsArchitecture
  readonly machine: string
  readonly nodeSha256: string
  readonly bunSha256: string
}) => {
  const node =
    input.architecture === "amd64" ? "node-linux-x64" : "node-linux-arm64"
  const bun = VM_BASE_TOOLS_BUN[input.architecture].directory
  return [
    `  ${input.machine})`,
    `    node_url='https://registry.npmjs.org/${node}/-/${node}-${VM_BASE_TOOLS_NODE_VERSION.slice(1)}.tgz'`,
    `    node_sha256='${input.nodeSha256}'`,
    `    bun_url='https://registry.npmjs.org/@oven/${bun}/-/${bun}-${VM_BASE_TOOLS_BUN_VERSION}.tgz'`,
    `    bun_sha256='${input.bunSha256}'`,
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
  ...guestArchives({
    architecture: "amd64",
    machine: "x86_64",
    nodeSha256:
      "61ecf27ad70afee991b671c28561eb497028294a67d132f9bbaac9ad73f81d3b",
    bunSha256:
      "0c72edca57b0cbf0a07a242daf0ea8ea96711827f042b80a1c383ce1cc51c771",
  }),
  ...guestArchives({
    architecture: "arm64",
    machine: "aarch64",
    nodeSha256:
      "fba3076c16d21e5d814577436bdcb782b9b66bed09c6fa8278298e8933288bbb",
    bunSha256:
      "c3cd56594c9d5d025df87f77c68ad4699a49b52551f0f3232be6f727533fe08c",
  }),
  "  *)",
  `    echo "base-tools: no pinned Node and Bun for $(uname -m)." >&2`,
  "    exit 1",
  "    ;;",
  "esac",
  'work="$(mktemp -d)"',
  "trap 'rm -rf \"$work\"' EXIT",
  'outer_vm_setup_fetch "$node_url" "$work/node.tgz" "$node_sha256"',
  'outer_vm_setup_fetch "$bun_url" "$work/bun.tgz" "$bun_sha256"',
  "mkdir -p /usr/local/bin",
  'tar -xzf "$work/node.tgz" -C /usr/local --strip-components=1 --no-same-owner package/bin/node package/include package/share',
  'tar -xzf "$work/bun.tgz" -C /usr/local --strip-components=1 --no-same-owner package/bin/bun',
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
