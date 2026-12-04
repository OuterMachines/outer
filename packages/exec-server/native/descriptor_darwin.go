package main

import "syscall"

func replaceDescriptor(from int, onto int) error {
	return syscall.Dup2(from, onto)
}
