package main

import "syscall"

func replaceDescriptor(from int, onto int) error {
	return syscall.Dup3(from, onto, 0)
}
