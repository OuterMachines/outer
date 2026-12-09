package main

import (
	"fmt"
	"os"
)

const ownSocketsRefusedCode = 126

func ownSocketsRefused(reason string) int {
	fmt.Fprintf(os.Stderr, "The command was not run: %s.\n", reason)
	return ownSocketsRefusedCode
}
