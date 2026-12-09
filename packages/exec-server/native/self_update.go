package main

import (
	"os"

	"github.com/outermachines/visor/guest"
)

type execServerBuild struct {
	known  chan struct{}
	digest string
}

func newExecServerBuild() *execServerBuild {
	return &execServerBuild{known: make(chan struct{})}
}

func (build *execServerBuild) ownDigest() string {
	<-build.known
	return build.digest
}

func (build *execServerBuild) digestSelf() {
	executable, err := os.Executable()
	if err == nil {
		build.digest, err = visor.FileDigest(executable)
	}
	if err != nil {
		build.digest = ""
	}
	close(build.known)
}
