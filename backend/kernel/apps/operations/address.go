package operations

// A host address is kept exactly as the operator entered it: a name, FQDN,
// IPv4 or IPv6 address with an optional port. Port 22 is assumed only when
// connecting or comparing, and is never added to what is stored or shown.

import (
	"fmt"
	"net"
	"strconv"
	"strings"
)

// HostOf is the address without its port or IPv6 brackets, as ssh expects it.
func HostOf(address string) string {
	if host, _, err := net.SplitHostPort(address); err == nil {
		return host
	}
	return strings.TrimSuffix(strings.TrimPrefix(address, "["), "]")
}

func validTarget(host string) bool {
	return safeTarget.MatchString(host) || (strings.Contains(host, ":") && net.ParseIP(host) != nil)
}

// endpoint returns what to connect to, assuming port 22 when none was entered.
func endpoint(address string) (string, string, error) {
	host, port, err := net.SplitHostPort(address)
	if err != nil {
		host, port = HostOf(address), "22"
		// Brackets belong only around an IPv6 address.
		if host != address && (address != "["+host+"]" || !strings.Contains(host, ":")) {
			return "", "", fmt.Errorf("invalid host address")
		}
	}
	n, err := strconv.Atoi(port)
	if !validTarget(host) || err != nil || n < 1 || n > 65535 {
		return "", "", fmt.Errorf("invalid host address")
	}
	return host, port, nil
}

// sameAddress reports whether two spellings reach the same endpoint.
func sameAddress(a, b string) bool {
	hostA, portA, errA := endpoint(a)
	hostB, portB, errB := endpoint(b)
	if errA != nil || errB != nil {
		return a == b
	}
	if ip := net.ParseIP(hostA); ip != nil {
		return ip.Equal(net.ParseIP(hostB)) && portA == portB
	}
	return hostA == hostB && portA == portB
}

func normalizeAddress(address string) (string, error) {
	address = strings.TrimSpace(address)
	if _, _, err := endpoint(address); err != nil {
		return "", err
	}
	return address, nil
}
