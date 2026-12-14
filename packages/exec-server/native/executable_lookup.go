package main

import (
	"bufio"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
)

type executableQuestion struct {
	RenderMinor int    `json:"renderMinor,omitempty"`
	ID          uint64 `json:"id"`
	Name        string `json:"name"`
	Path        string `json:"path"`
	Cwd         string `json:"cwd"`
}

func renderStatus(minor int) string {
	if runtime.GOOS != "linux" || minor < 128 || minor > 255 {
		return "unknown"
	}
	f, err := os.OpenFile(fmt.Sprintf("/dev/dri/renderD%d", minor), os.O_RDWR|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		return "absent"
	}
	defer f.Close()
	var stat syscall.Stat_t
	if err = syscall.Fstat(int(f.Fd()), &stat); err != nil || stat.Mode&syscall.S_IFMT != syscall.S_IFCHR || uint64(stat.Rdev) != uint64(226<<8|minor) {
		return "unknown"
	}
	return "present"
}

func executableStatus(q executableQuestion) string {
	if q.RenderMinor != 0 {
		return renderStatus(q.RenderMinor)
	}
	if !filepath.IsAbs(q.Cwd) || len(q.Name) == 0 || len(q.Name) > 128 || q.Name == "." || q.Name == ".." || strings.ContainsAny(q.Name, "/\\\x00") || strings.ContainsRune(q.Path, 0) {
		return "unknown"
	}
	result := "absent"
	for _, dir := range filepath.SplitList(q.Path) {
		if !filepath.IsAbs(dir) {
			dir = filepath.Join(q.Cwd, dir)
		}
		candidate := filepath.Join(dir, q.Name)
		info, err := os.Stat(candidate)
		if err != nil {
			if !errors.Is(err, os.ErrNotExist) && !errors.Is(err, syscall.ENOTDIR) {
				result = "unknown"
			}
			continue
		}
		if !info.Mode().IsRegular() {
			continue
		}
		if err := syscall.Access(candidate, 1); err == nil {
			return "present"
		} else if !errors.Is(err, os.ErrPermission) {
			result = "unknown"
		}
	}
	return result
}

func serveExecutableQuestions() {
	scanner := bufio.NewScanner(os.Stdin)
	for scanner.Scan() {
		var question executableQuestion
		if json.Unmarshal(scanner.Bytes(), &question) != nil || question.ID == 0 {
			continue
		}
		if _, err := fmt.Fprintf(os.Stdout, "%d %s\n", question.ID, executableStatus(question)); err != nil {
			return
		}
	}
}
