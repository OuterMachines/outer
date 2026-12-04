package main

import (
	"encoding/json"
	"fmt"
	"net"
	"net/netip"
	"os"
	"strings"
)

const defaultNameRange = "198.18.0.0/15"

type listenConfig struct {
	Vfkit     string `json:"vfkit,omitempty"`
	Tap       string `json:"tap,omitempty"`
	TapSocket string `json:"tap_socket,omitempty"`
}

type config struct {
	Subnet             string       `json:"subnet"`
	GatewayIP          string       `json:"gateway_ip"`
	GatewayMAC         string       `json:"gateway_mac"`
	GuestIP            string       `json:"guest_ip,omitempty"`
	GuestMAC           string       `json:"guest_mac,omitempty"`
	MTU                int          `json:"mtu,omitempty"`
	Listen             listenConfig `json:"listen"`
	EgressFile         string       `json:"egress_file"`
	Names              string       `json:"names"`
	NameRange          string       `json:"name_range,omitempty"`
	ReadyFile          string       `json:"ready_file,omitempty"`
	LogLevel           string       `json:"log_level,omitempty"`
	DialTimeoutSeconds int          `json:"dial_timeout_seconds,omitempty"`
}

func loadConfig(path string) (*config, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var c config
	decoder := json.NewDecoder(strings.NewReader(string(data)))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&c); err != nil {
		return nil, fmt.Errorf("%s: %w", path, err)
	}
	if err := c.check(); err != nil {
		return nil, fmt.Errorf("%s: %w", path, err)
	}
	return &c, nil
}

func (c *config) check() error {
	subnet, err := netip.ParsePrefix(c.Subnet)
	if err != nil || !subnet.Addr().Is4() {
		return fmt.Errorf("subnet %q is not an IPv4 network", c.Subnet)
	}
	gateway, err := netip.ParseAddr(c.GatewayIP)
	if err != nil || !subnet.Contains(gateway) {
		return fmt.Errorf("gateway_ip %q is not an address in %s", c.GatewayIP, c.Subnet)
	}
	if _, err := net.ParseMAC(c.GatewayMAC); err != nil {
		return fmt.Errorf("gateway_mac %q: %w", c.GatewayMAC, err)
	}
	if (c.GuestIP == "") != (c.GuestMAC == "") {
		return fmt.Errorf("guest_ip and guest_mac are given together or not at all")
	}
	if c.GuestIP != "" {
		guest, err := netip.ParseAddr(c.GuestIP)
		if err != nil || !subnet.Contains(guest) || guest == gateway {
			return fmt.Errorf("guest_ip %q is not another address in %s", c.GuestIP, c.Subnet)
		}
		if _, err := net.ParseMAC(c.GuestMAC); err != nil {
			return fmt.Errorf("guest_mac %q: %w", c.GuestMAC, err)
		}
	}
	if c.MTU == 0 {
		c.MTU = 1500
	}
	if c.MTU < 576 || c.MTU > 65535 {
		return fmt.Errorf("mtu %d is outside 576 to 65535", c.MTU)
	}
	listens := 0
	for _, named := range []string{c.Listen.Vfkit, c.Listen.Tap, c.Listen.TapSocket} {
		if named != "" {
			listens++
		}
	}
	if listens != 1 {
		return fmt.Errorf("listen names exactly one of vfkit, tap and tap_socket")
	}
	if c.EgressFile == "" {
		return fmt.Errorf("egress_file is missing")
	}
	if c.Names == "" {
		return fmt.Errorf("names is missing")
	}
	if c.NameRange == "" {
		c.NameRange = defaultNameRange
	}
	names, err := netip.ParsePrefix(c.NameRange)
	if err != nil || !names.Addr().Is4() || names.Bits() > 24 {
		return fmt.Errorf("name_range %q is not an IPv4 network of at least 256 addresses", c.NameRange)
	}
	if names.Overlaps(subnet) {
		return fmt.Errorf("name_range %s overlaps subnet %s", c.NameRange, c.Subnet)
	}
	if c.DialTimeoutSeconds <= 0 {
		c.DialTimeoutSeconds = 30
	}
	return nil
}
