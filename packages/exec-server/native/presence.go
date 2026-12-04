package main

import (
	"sync"
	"time"
)

type gatewayPresence struct {
	mu        sync.Mutex
	watched   bool
	connected bool
	since     time.Time
}

var placeGateway = &gatewayPresence{}

func (presence *gatewayPresence) arrived() {
	presence.mu.Lock()
	defer presence.mu.Unlock()
	presence.watched = true
	presence.connected = true
	presence.since = time.Now()
}

func (presence *gatewayPresence) left() {
	presence.mu.Lock()
	defer presence.mu.Unlock()
	presence.watched = true
	presence.connected = false
}

func (presence *gatewayPresence) holdLeft(hold time.Duration) time.Duration {
	presence.mu.Lock()
	defer presence.mu.Unlock()
	if !presence.watched {
		return 0
	}
	if !presence.connected {
		return hold
	}
	return max(0, hold-time.Since(presence.since))
}
