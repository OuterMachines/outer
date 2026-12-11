package main

import (
	"bufio"
	"container/list"
	"errors"
	"fmt"
	"net/netip"
	"os"
	"strings"
	"sync"
)

const maxNameBookEntries = 16384

type nameBookEntry struct {
	addr netip.Addr
	name string
}

type nameBook struct {
	mu      sync.Mutex
	path    string
	prefix  netip.Prefix
	next    netip.Addr
	byName  map[string]*list.Element
	byAddr  map[netip.Addr]*list.Element
	lru     *list.List
	maxSize int
	file    *os.File
}

func openNameBook(path string, prefix netip.Prefix) (*nameBook, error) {
	masked := prefix.Masked()
	book := &nameBook{
		path:    path,
		prefix:  masked,
		next:    masked.Addr().Next(),
		byName:  map[string]*list.Element{},
		byAddr:  map[netip.Addr]*list.Element{},
		lru:     list.New(),
		maxSize: maxNameBookEntries,
	}
	if existing, err := os.Open(path); err == nil {
		scanner := bufio.NewScanner(existing)
		for scanner.Scan() {
			address, name, found := strings.Cut(scanner.Text(), " ")
			parsed, err := netip.ParseAddr(address)
			if !found || err != nil || !book.prefix.Contains(parsed) || !validName(name) {
				continue
			}
			book.recordLoaded(parsed, name)
			if !parsed.Less(book.next) {
				book.next = parsed.Next()
			}
		}
		existing.Close()
		if err := scanner.Err(); err != nil {
			return nil, fmt.Errorf("names %s: %w", path, err)
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return nil, fmt.Errorf("names %s: %w", path, err)
	}
	file, err := os.OpenFile(path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
	if err != nil {
		return nil, fmt.Errorf("names %s: %w", path, err)
	}
	book.file = file
	return book, nil
}

func (b *nameBook) recordLoaded(addr netip.Addr, name string) {
	if old, ok := b.byName[name]; ok {
		entry := old.Value.(nameBookEntry)
		delete(b.byAddr, entry.addr)
		b.lru.Remove(old)
	}
	if old, ok := b.byAddr[addr]; ok {
		entry := old.Value.(nameBookEntry)
		delete(b.byName, entry.name)
		b.lru.Remove(old)
	}
	elem := b.lru.PushBack(nameBookEntry{addr: addr, name: name})
	b.byName[name] = elem
	b.byAddr[addr] = elem
}

func (b *nameBook) compactLocked() error {
	pending := b.path + ".tmp"
	tmp, err := os.OpenFile(pending, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	writer := bufio.NewWriter(tmp)
	for elem := b.lru.Front(); elem != nil; elem = elem.Next() {
		entry := elem.Value.(nameBookEntry)
		if _, err := fmt.Fprintf(writer, "%s %s\n", entry.addr, entry.name); err != nil {
			tmp.Close()
			_ = os.Remove(pending)
			return err
		}
	}
	if err := writer.Flush(); err != nil {
		tmp.Close()
		_ = os.Remove(pending)
		return err
	}
	if err := tmp.Close(); err != nil {
		_ = os.Remove(pending)
		return err
	}
	if err := os.Rename(pending, b.path); err != nil {
		_ = os.Remove(pending)
		return err
	}
	reopened, err := os.OpenFile(b.path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	if b.file != nil {
		_ = b.file.Close()
	}
	b.file = reopened
	return nil
}

func (b *nameBook) address(name string) (netip.Addr, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if elem, ok := b.byName[name]; ok {
		b.lru.MoveToBack(elem)
		return elem.Value.(nameBookEntry).addr, nil
	}
	var address netip.Addr
	evicted := false
	if b.lru.Len() < b.maxSize && b.prefix.Contains(b.next) && b.next != lastAddress(b.prefix) {
		address = b.next
		b.next = address.Next()
	} else if oldest := b.lru.Front(); oldest != nil {
		entry := oldest.Value.(nameBookEntry)
		delete(b.byName, entry.name)
		delete(b.byAddr, entry.addr)
		b.lru.Remove(oldest)
		address = entry.addr
		evicted = true
	} else {
		return netip.Addr{}, fmt.Errorf("every address in %s is taken", b.prefix)
	}
	elem := b.lru.PushBack(nameBookEntry{addr: address, name: name})
	b.byName[name] = elem
	b.byAddr[address] = elem
	if evicted {
		if err := b.compactLocked(); err != nil {
			return netip.Addr{}, err
		}
		return address, nil
	}
	if _, err := fmt.Fprintf(b.file, "%s %s\n", address, name); err != nil {
		delete(b.byName, name)
		delete(b.byAddr, address)
		b.lru.Remove(elem)
		return netip.Addr{}, err
	}
	return address, nil
}

func (b *nameBook) name(address netip.Addr) (string, bool) {
	b.mu.Lock()
	defer b.mu.Unlock()
	elem, ok := b.byAddr[address]
	if !ok {
		return "", false
	}
	b.lru.MoveToBack(elem)
	return elem.Value.(nameBookEntry).name, true
}

func (b *nameBook) contains(address netip.Addr) bool {
	return b.prefix.Contains(address)
}

func lastAddress(prefix netip.Prefix) netip.Addr {
	bytes := prefix.Masked().Addr().As4()
	host := 32 - prefix.Bits()
	value := uint32(bytes[0])<<24 | uint32(bytes[1])<<16 | uint32(bytes[2])<<8 | uint32(bytes[3])
	value |= (1 << host) - 1
	return netip.AddrFrom4([4]byte{byte(value >> 24), byte(value >> 16), byte(value >> 8), byte(value)})
}

func validName(name string) bool {
	if len(name) == 0 || len(name) > 253 || !strings.Contains(name, ".") {
		return false
	}
	if name == "localhost" || strings.HasSuffix(name, ".localhost") || strings.HasSuffix(name, ".local") || strings.HasSuffix(name, ".arpa") {
		return false
	}
	for _, label := range strings.Split(name, ".") {
		if len(label) == 0 || len(label) > 63 || label[0] == '-' || label[len(label)-1] == '-' {
			return false
		}
		for _, character := range label {
			if !(character >= 'a' && character <= 'z' || character >= '0' && character <= '9' || character == '-' || character == '_') {
				return false
			}
		}
	}
	if _, err := netip.ParseAddr(name); err == nil {
		return false
	}
	return true
}
