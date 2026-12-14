package main

import (
	"os"

	"github.com/outermachines/visor/guest"
)

const usage = "usage: outer-exec-server --state-path <absolute-path> --max-frame-bytes <bytes> [--attached-root <absolute-path>] (in a VM whose host names its dial port)\n       outer-exec-server --listen-unix <absolute-directory> --runtime-root <absolute-path>\n       outer-exec-server --listen-tcp <host:port> --runtime-root <absolute-path>\n       outer-exec-server command --socket <path> [--network] [--root <absolute-path>]... -- <absolute-executable> [arguments]...\n       outer-exec-server mcp-server [--pack <absolute-path>]... -- <absolute-executable> [arguments]...\n       outer-exec-server read-only -- <absolute-executable> [arguments]...\n       outer-exec-server own-sockets --check | -- <absolute-executable> [arguments]...\n       outer-exec-server command-host\n       outer-exec-server hold\n       outer-exec-server joined [--set <name>=<value>]... -- <absolute-executable> [arguments]...\n       outer-exec-server join [--token-file <path>] [--name <name>] [--label <key>=<value>]... [--label-from <variable>]... [--ephemeral] [--no-env | --env-only <name>[,<name>]...] [--state-path <absolute-path>] [--until-released] [--timeout <duration>] [--reconnect-for <duration>]\n       outer-exec-server dial --socket <path> --state-path <absolute-path> [--max-frame-bytes <bytes>] [--reconnect-for <duration>] [--log <absolute-path>]"

func main() {
	os.Exit(visor.Main(os.Args, outerExtension(&outerServer{})))
}
