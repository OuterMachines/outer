package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"strings"
	"time"
)

const (
	placePackageArtifact        = "outer-place"
	placePackageManifest        = "manifest.json"
	placePackageRuntimeFolder   = "runtime"
	joinHeldRuntimesMost        = 8
	joinRuntimeFetchTimeout     = 10 * time.Minute
	joinRuntimeArchiveMostBytes = 1 << 30
	joinReasonMostRunes         = 200
)

var joinVersionName = regexp.MustCompile(`^[0-9A-Za-z][0-9A-Za-z.+-]{0,63}$`)

type placePackage struct {
	root    string
	version string
}

type placePackageManifestFields struct {
	Artifact string `json:"artifact"`
	Version  string `json:"version"`
}

func ownPlacePackage() (placePackage, bool) {
	executable, err := os.Executable()
	if err != nil {
		return placePackage{}, false
	}
	resolved, err := filepath.EvalSymlinks(executable)
	if err != nil {
		return placePackage{}, false
	}
	root := filepath.Dir(filepath.Dir(resolved))
	content, err := os.ReadFile(filepath.Join(root, placePackageManifest))
	if err != nil {
		return placePackage{}, false
	}
	var fields placePackageManifestFields
	if json.Unmarshal(content, &fields) != nil || fields.Artifact != placePackageArtifact {
		return placePackage{}, false
	}
	return placePackage{root: root, version: fields.Version}, true
}

func shortDigest(digest string) string {
	trimmed := strings.TrimPrefix(digest, "sha256:")
	if len(trimmed) > 12 {
		return "sha256:" + trimmed[:12]
	}
	return digest
}

func linkPackagedRuntimes(runtimeRoot string) []string {
	found, ok := ownPlacePackage()
	if !ok {
		return nil
	}
	entries, err := os.ReadDir(filepath.Join(found.root, placePackageRuntimeFolder))
	if err != nil {
		return nil
	}
	if err := os.MkdirAll(runtimeRoot, 0700); err != nil {
		return nil
	}
	linked := []string{}
	for _, entry := range entries {
		if !entry.Type().IsRegular() || !runtimeArtifactName(entry.Name()) {
			continue
		}
		source := filepath.Join(found.root, placePackageRuntimeFolder, entry.Name())
		target := filepath.Join(runtimeRoot, entry.Name())
		if _, err := os.Lstat(target); err != nil {
			if os.Link(source, target) != nil && os.Symlink(source, target) != nil {
				continue
			}
		}
		linked = append(linked, "sha256:"+entry.Name())
		fmt.Fprintf(os.Stderr, "outer-exec-server join: Outer %s's place package at %s holds the runtime %s.\n", found.version, found.root, shortDigest("sha256:"+entry.Name()))
	}
	return linked
}

func heldRuntimes(runtimeRoot string) []string {
	entries, err := os.ReadDir(runtimeRoot)
	if err != nil {
		return []string{}
	}
	type held struct {
		digest   string
		modified time.Time
	}
	found := []held{}
	for _, entry := range entries {
		if !runtimeArtifactName(entry.Name()) || !(entry.Type().IsRegular() || entry.Type()&os.ModeSymlink != 0) {
			continue
		}
		info, err := os.Stat(filepath.Join(runtimeRoot, entry.Name()))
		if err != nil || !info.Mode().IsRegular() {
			continue
		}
		found = append(found, held{digest: "sha256:" + entry.Name(), modified: info.ModTime()})
	}
	slices.SortFunc(found, func(left, right held) int { return right.modified.Compare(left.modified) })
	digests := []string{}
	for _, entry := range found[:min(len(found), joinHeldRuntimesMost)] {
		digests = append(digests, entry.digest)
	}
	return digests
}

type joinFetchAsked struct {
	digest         string
	version        string
	address        string
	installCommand string
}

func (asked *joinFetchAsked) Error() string {
	return "The Gateway runs Outer " + asked.version + "'s runtime " + shortDigest(asked.digest) + ", which this place does not hold."
}

type joinRuntimeFetch struct {
	Digest string `json:"digest"`
	From   string `json:"from"`
	Ms     *int64 `json:"ms,omitempty"`
	Reason string `json:"reason,omitempty"`
}

func fetchJoinRuntime(runtimeRoot string, asked *joinFetchAsked) joinRuntimeFetch {
	started := time.Now()
	result := joinRuntimeFetch{Digest: asked.digest, From: asked.address}
	if err := downloadJoinRuntime(runtimeRoot, asked); err != nil {
		result.Reason = shownReason(err.Error())
		fmt.Fprintf(os.Stderr, "outer-exec-server join: could not fetch Outer %s's runtime %s from %s: %s\n", asked.version, shortDigest(asked.digest), asked.address, result.Reason)
		return result
	}
	elapsed := time.Since(started).Milliseconds()
	result.Ms = &elapsed
	fmt.Fprintf(os.Stderr, "outer-exec-server join: fetched Outer %s's runtime %s from %s in %.1f s and checked its digest.\n", asked.version, shortDigest(asked.digest), asked.address, float64(elapsed)/1000)
	return result
}

func downloadJoinRuntime(runtimeRoot string, asked *joinFetchAsked) error {
	if !validExecServerDigest(asked.digest) {
		return errors.New("the Gateway named no runtime digest this place can check")
	}
	if asked.address == "" {
		return errors.New("the Gateway names no address its release is published at")
	}
	parsed, err := url.Parse(asked.address)
	if err != nil || (parsed.Scheme != "https" && parsed.Scheme != "http") || parsed.Host == "" || parsed.User != nil {
		return errors.New("the Gateway's release address is not an http or https address")
	}
	if !joinVersionName.MatchString(asked.version) {
		return errors.New("the Gateway named a version this place cannot find in the archive")
	}
	if err := os.MkdirAll(runtimeRoot, 0700); err != nil {
		return errors.New("this place could not make its runtime folder")
	}
	ctx, cancel := context.WithTimeout(context.Background(), joinRuntimeFetchTimeout)
	defer cancel()
	download, err := joinDownloadCommand(ctx, parsed.String())
	if err != nil {
		return err
	}
	tarPath, err := exec.LookPath("tar")
	if err != nil {
		return errors.New("this machine has no tar to unpack it with")
	}
	wanted := strings.TrimPrefix(asked.digest, "sha256:")
	member := fmt.Sprintf("place-%s-%s-%s/%s/%s", asked.version, joinArchivePlatform(), joinArchitecture(), placePackageRuntimeFolder, wanted)
	unpack := exec.CommandContext(ctx, tarPath, "-xzOf", "-", member)
	var downloadFailure, unpackFailure bytes.Buffer
	download.Stderr = &downloadFailure
	unpack.Stderr = &unpackFailure
	archive, err := download.StdoutPipe()
	if err != nil {
		return errors.New("this place could not start its download")
	}
	unpack.Stdin = archive
	runtimeBytes, err := unpack.StdoutPipe()
	if err != nil {
		return errors.New("this place could not start its download")
	}
	if download.Start() != nil {
		return errors.New("this place could not start its download")
	}
	if unpack.Start() != nil {
		_ = download.Process.Kill()
		_ = download.Wait()
		return errors.New("this place could not start unpacking it")
	}
	installed := installFetchedRuntime(runtimeRoot, wanted, runtimeBytes)
	_, _ = io.Copy(io.Discard, runtimeBytes)
	unpacked := unpack.Wait()
	downloaded := download.Wait()
	switch {
	case ctx.Err() != nil:
		return errors.New("the download did not finish within " + joinRuntimeFetchTimeout.String())
	case downloaded != nil:
		return failureLine("the download failed", downloadFailure.String())
	case unpacked != nil:
		return failureLine("its archive holds no runtime with the digest the Gateway named", unpackFailure.String())
	}
	return installed
}

func failureLine(what string, said string) error {
	lines := strings.Split(strings.TrimSpace(said), "\n")
	last := strings.TrimSpace(lines[len(lines)-1])
	if last == "" {
		return errors.New(what)
	}
	return fmt.Errorf("%s: %s", what, last)
}

func joinArchivePlatform() string {
	if runtime.GOOS == "darwin" {
		return "darwin"
	}
	return runtime.GOOS
}

func joinDownloadCommand(ctx context.Context, address string) (*exec.Cmd, error) {
	if curl, err := exec.LookPath("curl"); err == nil {
		return exec.CommandContext(ctx, curl, "-fsSL", "--proto", "=https,http", "--max-redirs", "5", "--max-filesize", fmt.Sprint(joinRuntimeArchiveMostBytes), address), nil
	}
	if wget, err := exec.LookPath("wget"); err == nil {
		return exec.CommandContext(ctx, wget, "-q", "-O", "-", address), nil
	}
	return nil, errors.New("this machine has neither curl nor wget to download it with")
}

func installFetchedRuntime(runtimeRoot string, wanted string, source io.Reader) error {
	file, err := os.CreateTemp(runtimeRoot, ".fetch-")
	if err != nil {
		return errors.New("this place could not write into its runtime folder")
	}
	name := file.Name()
	defer os.Remove(name)
	hash := sha256.New()
	written, err := io.Copy(io.MultiWriter(file, hash), io.LimitReader(source, maximumRuntimeArtifactBytes+1))
	if err != nil {
		_ = file.Close()
		return errors.New("the runtime could not be written")
	}
	if written > maximumRuntimeArtifactBytes {
		_ = file.Close()
		return errors.New("the runtime is larger than Outer runs")
	}
	if hex.EncodeToString(hash.Sum(nil)) != wanted {
		_ = file.Close()
		return errors.New("the runtime it downloaded does not have the digest the Gateway named")
	}
	if file.Chmod(0500) != nil || file.Sync() != nil || file.Close() != nil {
		return errors.New("the runtime could not be kept")
	}
	if os.Rename(name, filepath.Join(runtimeRoot, wanted)) != nil {
		return errors.New("the runtime could not be kept")
	}
	return nil
}

func shownReason(reason string) string {
	runes := []rune(reason)
	if len(runes) <= joinReasonMostRunes {
		return reason
	}
	return string(runes[:joinReasonMostRunes-3]) + "..."
}

func joinJobEnvironment(environ []string, only []string, none bool) map[string]string {
	kept := map[string]string{}
	if none {
		return kept
	}
	for _, entry := range environ {
		name, value, found := strings.Cut(entry, "=")
		if !found || name == "" || name == "_" || strings.HasPrefix(name, "OUTER_") {
			continue
		}
		if only != nil && !slices.Contains(only, name) {
			continue
		}
		kept[name] = value
	}
	return kept
}

func withJobEnvironment(outer []string, job map[string]string) []string {
	if len(job) == 0 {
		return outer
	}
	merged := map[string]string{}
	order := []string{}
	set := func(name string, value string) {
		if _, present := merged[name]; !present {
			order = append(order, name)
		}
		merged[name] = value
	}
	for _, entry := range outer {
		if name, value, found := strings.Cut(entry, "="); found && name != "" {
			set(name, value)
		}
	}
	names := make([]string, 0, len(job))
	for name := range job {
		names = append(names, name)
	}
	slices.Sort(names)
	for _, name := range names {
		if strings.HasPrefix(name, "OUTER_") {
			continue
		}
		value := job[name]
		outerValue, outerSets := merged[name]
		if name == "PATH" && outerSets {
			entries := filepath.SplitList(outerValue)
			for _, entry := range filepath.SplitList(value) {
				if entry != "" && !slices.Contains(entries, entry) {
					entries = append(entries, entry)
				}
			}
			set(name, strings.Join(entries, string(os.PathListSeparator)))
			continue
		}
		if outerSets {
			continue
		}
		set(name, value)
	}
	environment := make([]string, 0, len(order))
	for _, name := range order {
		environment = append(environment, name+"="+merged[name])
	}
	return environment
}
