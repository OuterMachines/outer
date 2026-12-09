package main

import (
	"context"
	"net"
)

func peerProcessID(connection *net.UnixConn) (int, error) {
	return 0, errCommandRefused
}

func parentProcessIDs() (map[int]int, error) {
	return nil, errCommandRefused
}

func startCommandsIn(ctx context.Context, place *outerServer, folder string) error {
	return nil
}
