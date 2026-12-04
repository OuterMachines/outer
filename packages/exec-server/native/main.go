package main

import (
	"fmt"
	"os"
	"path/filepath"
)

const usage = "usage: outer-exec-server --state-path <absolute-path> --max-frame-bytes <bytes> [--attached-root <absolute-path>] (in a VM whose host names its dial port)\n       outer-exec-server command --socket <path> [--network] [--root <absolute-path>]... -- <absolute-executable> [arguments]...\n       outer-exec-server mcp-server [--pack <absolute-path>]... -- <absolute-executable> [arguments]...\n       outer-exec-server read-only -- <absolute-executable> [arguments]...\n       outer-exec-server own-sockets --check | -- <absolute-executable> [arguments]...\n       outer-exec-server command-host\n       outer-exec-server hold\n       outer-exec-server joined [--set <name>=<value>]... -- <absolute-executable> [arguments]...\n       outer-exec-server join [--token-file <path>] [--name <name>] [--label <key>=<value>]... [--label-from <variable>]... [--ephemeral] [--no-env | --env-only <name>[,<name>]...] [--state-path <absolute-path>] [--until-released] [--timeout <duration>] [--reconnect-for <duration>]\n       outer-exec-server dial --socket <path> --state-path <absolute-path> [--max-frame-bytes <bytes>] [--reconnect-for <duration>] [--log <absolute-path>]"

func main() {
	if code, ran := runProcessTool(filepath.Base(os.Args[0]), os.Args[1:]); ran {
		os.Exit(code)
	}
	if len(os.Args) == 2 && os.Args[1] == "--help" {
		fmt.Fprintln(os.Stdout, usage)
		return
	}
	if len(os.Args) > 1 && os.Args[1] == "command" {
		os.Exit(runCommand(os.Args[2:]))
	}
	if len(os.Args) > 1 && os.Args[1] == "mcp-server" {
		os.Exit(runMcpServer(os.Args[2:]))
	}
	if len(os.Args) > 1 && os.Args[1] == "command-host" {
		os.Exit(runCommandHost(os.Args[2:]))
	}
	if len(os.Args) > 1 && os.Args[1] == "hold" {
		os.Exit(runHold(os.Args[2:]))
	}
	if len(os.Args) > 1 && os.Args[1] == "joined" {
		os.Exit(runJoined(os.Args[2:]))
	}
	if len(os.Args) > 1 && os.Args[1] == "read-only" {
		os.Exit(runReadOnly(os.Args[2:]))
	}
	if len(os.Args) > 1 && os.Args[1] == "own-sockets" {
		os.Exit(runOwnSockets(os.Args[2:]))
	}
	if len(os.Args) > 1 && os.Args[1] == "dial" {
		os.Exit(runDial(os.Args[2:]))
	}
	if len(os.Args) > 1 && os.Args[1] == "join" {
		os.Exit(runJoin(os.Args[2:]))
	}
	if err := runVsock(os.Args); err != nil {
		fmt.Fprintf(os.Stderr, "exec-server:%s\n", failureCode(err))
		os.Exit(1)
	}
}
