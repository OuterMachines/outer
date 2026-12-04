package main

import (
	"fmt"
	"os"
)

func runHold([]string) int {
	fmt.Fprintln(os.Stderr, "exec-server: hold runs only on Linux")
	return 2
}

func runJoined([]string) int {
	fmt.Fprintln(os.Stderr, "exec-server: joined runs only on Linux")
	return 2
}
