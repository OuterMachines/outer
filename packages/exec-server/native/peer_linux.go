package main

import "syscall"

func peerUserID(descriptor uintptr) (uint32, error) {
	credential, err := syscall.GetsockoptUcred(int(descriptor), syscall.SOL_SOCKET, syscall.SO_PEERCRED)
	if err != nil {
		return 0, err
	}
	return credential.Uid, nil
}
