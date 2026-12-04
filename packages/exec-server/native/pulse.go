package main

import (
	"crypto/rand"
	"encoding/hex"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"
)

const placePulseEnvironment = "OUTER_PLACE_PULSE"

const placePulseRequest = placePulseEnvironment + "=asked"

const placePulseEvery = 2 * time.Second

type placePulse struct {
	root *os.Root
	name string
}

func placePulseOf(environment []string) (*placePulse, string) {
	folder := ""
	for _, entry := range environment {
		if value, found := strings.CutPrefix(entry, "TMPDIR="); found {
			folder = value
		}
	}
	if folder == "" || !filepath.IsAbs(folder) || filepath.Clean(folder) != folder {
		return nil, ""
	}
	suffix := make([]byte, 8)
	if _, err := rand.Read(suffix); err != nil {
		return nil, ""
	}
	root, err := os.OpenRoot(folder)
	if err != nil {
		return nil, ""
	}
	name := "outer-place-pulse-" + hex.EncodeToString(suffix)
	return &placePulse{root: root, name: name}, placePulseEnvironment + "=" + filepath.Join(folder, name)
}

func (pulse *placePulse) close() {
	if pulse != nil {
		_ = pulse.root.Close()
	}
}

func (pulse *placePulse) beat(done <-chan struct{}) {
	defer pulse.root.Close()
	ticker := time.NewTicker(placePulseEvery)
	defer ticker.Stop()
	for {
		pulse.write()
		select {
		case <-done:
			_ = pulse.root.Remove(pulse.name)
			return
		case <-ticker.C:
		}
	}
}

func (pulse *placePulse) write() {
	file, err := pulse.root.OpenFile(pulse.name, os.O_WRONLY|os.O_CREATE|os.O_TRUNC|syscall.O_NONBLOCK|syscall.O_NOFOLLOW, 0o600)
	if err != nil {
		return
	}
	if info, err := file.Stat(); err == nil && info.Mode().IsRegular() {
		_, _ = file.WriteString(strconv.FormatInt(time.Now().UnixMilli(), 10))
	}
	_ = file.Close()
}
