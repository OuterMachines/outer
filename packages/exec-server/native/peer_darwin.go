package main

import (
	"syscall"
	"unsafe"
)

const (
	localPeerCredentialLevel  = 0
	localPeerCredentialOption = 1
)

type peerCredential struct {
	version uint32
	uid     uint32
	groups  int16
	group   [16]uint32
}

func peerUserID(descriptor uintptr) (uint32, error) {
	var credential peerCredential
	size := uint32(unsafe.Sizeof(credential))
	_, _, errno := syscall.Syscall6(syscall.SYS_GETSOCKOPT, descriptor, localPeerCredentialLevel, localPeerCredentialOption, uintptr(unsafe.Pointer(&credential)), uintptr(unsafe.Pointer(&size)), 0)
	if errno != 0 {
		return 0, errno
	}
	return credential.uid, nil
}
