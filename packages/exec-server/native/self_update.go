package main

import (
	"crypto/sha256"
	"encoding/hex"
	"io"
	"os"
	"strings"
)

type execServerBuild struct {
	known  chan struct{}
	digest string
}

func newExecServerBuild() *execServerBuild {
	return &execServerBuild{known: make(chan struct{})}
}

func validExecServerDigest(value string) bool {
	if len(value) != 71 || !strings.HasPrefix(value, "sha256:") {
		return false
	}
	decoded, err := hex.DecodeString(value[7:])
	return err == nil && hex.EncodeToString(decoded) == value[7:]
}

func fileDigest(path string) (string, error) {
	file, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer file.Close()
	hash := sha256.New()
	if _, err := io.Copy(hash, file); err != nil {
		return "", err
	}
	return "sha256:" + hex.EncodeToString(hash.Sum(nil)), nil
}

func (build *execServerBuild) ownDigest() string {
	<-build.known
	return build.digest
}

func (build *execServerBuild) digestSelf() {
	executable, err := os.Executable()
	if err == nil {
		build.digest, err = fileDigest(executable)
	}
	if err != nil {
		build.digest = ""
	}
	close(build.known)
}
