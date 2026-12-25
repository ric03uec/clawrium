// clawctl is the self-contained terminal client for a Clawrium kernel.
package clawctl

import (
	"bufio"
	"bytes"
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/ric03uec/clawrium/backend/client/system/config"
	"github.com/ric03uec/clawrium/backend/system/version"
	"golang.org/x/term"
)

const (
	// Ordinary control-plane requests should fail quickly when the server is
	// unreachable. A live host status refresh is a synchronous Ansible run,
	// whose bounded kernel deadline is 25 seconds, so it needs its own budget.
	timeout           = 5 * time.Second
	hostCheckTimeout  = 30 * time.Second
	hostDeleteTimeout = 30 * time.Second
	// Each confirmed association is removed by its own bounded remote operation.
	uninstallAllowance = 100 * time.Second
)

type client struct {
	base, token string
	http        *http.Client
}
type health struct {
	Status   string `json:"status"`
	Version  string `json:"version"`
	Database string `json:"database"`
}
type sandbox struct {
	Name            string            `json:"name"`
	Identifier      string            `json:"identifier"`
	Description     string            `json:"description"`
	Labels          map[string]string `json:"labels"`
	MaxInstallCount int               `json:"max_install_count"`
	User            string            `json:"user"`
	KeyFingerprint  string            `json:"key_fingerprint"`
	KeyReplacedAt   string            `json:"key_replaced_at"`
	Hosts           []struct {
		Name        string `json:"name"`
		State       string `json:"state"`
		Reason      string `json:"reason"`
		Warning     string `json:"warning"`
		InstalledAt string `json:"installed_at"`
		KeyOnHost   string `json:"key_fingerprint"`
	} `json:"hosts"`
	Agents []agent `json:"agents"`
}
type sandboxOperation struct {
	SandboxIdentifier string     `json:"sandbox_identifier"`
	Host              string     `json:"host"`
	ID                string     `json:"id"`
	Status            string     `json:"status"`
	Reason            string     `json:"reason"`
	Warning           string     `json:"warning"`
	Lines             []string   `json:"lines"`
	Entries           []logEntry `json:"entries"`
}

type logEntry struct {
	Text   string    `json:"text"`
	Result string    `json:"result"`
	Detail string    `json:"detail"`
	At     time.Time `json:"at"`
}

// printEntries writes one line per step, with its time and how it ended.
func printEntries(entries []logEntry, lines []string) {
	if len(entries) == 0 {
		for _, line := range lines {
			fmt.Println(line)
		}
		return
	}
	for _, e := range entries {
		line := e.Text
		if e.Result != "" {
			line += " [" + e.Result + "]"
		}
		if e.Detail != "" {
			line += ": " + e.Detail
		}
		fmt.Printf("%s %s\n", e.At.UTC().Format(time.TimeOnly), line)
	}
}

func printSandbox(s sandbox) {
	fmt.Printf("Name: %s\nIdentifier: %s\nDescription: %s\nUser: %s\nKey fingerprint: %s\nMax install count: %d\n", s.Name, s.Identifier, valueOr(s.Description, "none"), s.User, s.KeyFingerprint, s.MaxInstallCount)
	if s.KeyReplacedAt != "" {
		fmt.Printf("Key replaced at: %s\n", s.KeyReplacedAt)
	}
	labels := make([]string, 0, len(s.Labels))
	for k, v := range s.Labels {
		labels = append(labels, k+"="+v)
	}
	sort.Strings(labels)
	if len(labels) > 0 {
		fmt.Printf("Labels: %s\n", strings.Join(labels, ", "))
	}
	if len(s.Hosts) == 0 {
		fmt.Println("Hosts: none")
	} else {
		for _, h := range s.Hosts {
			suffix := ""
			if h.Reason != "" {
				suffix += ": " + h.Reason
			}
			if h.InstalledAt != "" {
				suffix += " at " + h.InstalledAt
			}
			fmt.Printf("Host: %s (%s%s)\n", h.Name, h.State, suffix)
			if h.InstalledAt != "" && h.KeyOnHost != "" {
				fmt.Printf("Key on %s: %s\n", h.Name, h.KeyOnHost)
			}
			if h.Warning != "" {
				fmt.Printf("Warning on %s: %s\n", h.Name, h.Warning)
			}
		}
	}
	if len(s.Agents) == 0 {
		fmt.Println("Agents: none")
	}
	for _, a := range s.Agents {
		names := make([]string, len(a.Providers))
		for i, p := range a.Providers {
			names[i] = printable(p.Name)
		}
		fmt.Printf("Agent: %s (%s, %s, default provider %s) version %s, providers %s\n", printable(a.Name), a.Type, stateText(a.State, a.StateReason), valueOr(printable(a.DefaultProvider), "none"), a.Version, valueOr(strings.Join(names, ", "), "none"))
	}
}
func sandboxEditArgs(args []string) (string, map[string]any, error) {
	if len(args) == 0 {
		return "", nil, errors.New("sandbox is required")
	}
	ref := args[0]
	body := map[string]any{}
	labels := map[string]string{}
	labelsSet := false
	for i := 1; i < len(args); i++ {
		switch args[i] {
		case "--name", "--description", "--max-install-count":
			flag := args[i]
			i++
			if i >= len(args) {
				return "", nil, fmt.Errorf("%s requires a value", flag)
			}
			if flag == "--name" {
				body["name"] = args[i]
			} else if flag == "--description" {
				body["description"] = args[i]
			} else {
				n, e := strconv.Atoi(args[i])
				if e != nil || n < 1 {
					return "", nil, errors.New("max install count must be a whole number of 1 or more")
				}
				body["max_install_count"] = n
			}
		case "--label":
			i++
			if i >= len(args) {
				return "", nil, errors.New("--label requires KEY=VALUE")
			}
			p := strings.SplitN(args[i], "=", 2)
			if len(p) != 2 || p[0] == "" || p[1] == "" {
				return "", nil, errors.New("--label requires KEY=VALUE")
			}
			labels[p[0]] = p[1]
			labelsSet = true
		case "--replace-keys":
			body["replace_keys"] = true
		default:
			return "", nil, fmt.Errorf("unknown option %s", args[i])
		}
	}
	if labelsSet {
		body["labels"] = labels
	}
	if len(body) == 0 {
		return "", nil, errors.New("provide an edit option")
	}
	return ref, body, nil
}
func sandboxCreateArgs(args []string) (string, string, map[string]string, *int, error) {
	if len(args) == 0 {
		return "", "", nil, nil, errors.New("name is required")
	}
	name := args[0]
	description := ""
	labels := map[string]string{}
	var max *int
	for i := 1; i < len(args); i++ {
		switch args[i] {
		case "--description":
			i++
			if i >= len(args) {
				return "", "", nil, nil, errors.New("--description requires a value")
			}
			description = args[i]
		case "--label":
			i++
			if i >= len(args) {
				return "", "", nil, nil, errors.New("--label requires KEY=VALUE")
			}
			p := strings.SplitN(args[i], "=", 2)
			if len(p) != 2 || p[0] == "" || p[1] == "" {
				return "", "", nil, nil, errors.New("--label requires KEY=VALUE")
			}
			labels[p[0]] = p[1]
		case "--max-install-count":
			i++
			if i >= len(args) {
				return "", "", nil, nil, errors.New("--max-install-count requires a whole number")
			}
			n, e := strconv.Atoi(args[i])
			if e != nil || n < 1 {
				return "", "", nil, nil, errors.New("max install count must be a whole number of 1 or more")
			}
			max = &n
		default:
			return "", "", nil, nil, fmt.Errorf("unknown option %s", args[i])
		}
	}
	return name, description, labels, max, nil
}

type host struct {
	ID                    string            `json:"id"`
	Name                  string            `json:"name"`
	Kind                  string            `json:"kind"`
	Address               string            `json:"address"`
	Labels                map[string]string `json:"labels"`
	Platform              string            `json:"platform"`
	DesiredState          string            `json:"desired_state"`
	ActualState           string            `json:"actual_state"`
	Readiness             string            `json:"readiness"`
	CreatedAt             string            `json:"created_at"`
	UpdatedAt             string            `json:"updated_at"`
	LastCheckedAt         string            `json:"last_checked_at"`
	LastObservedAt        string            `json:"last_observed_at"`
	ObservationAgeSeconds *int64            `json:"observation_age_seconds"`
	Observation           observation       `json:"observation"`
	LastKnownObservation  observation       `json:"last_known_observation"`
	EnrollmentID          string            `json:"enrollment_id,omitempty"`
	Setup                 string            `json:"setup,omitempty"`
	Account               string            `json:"account,omitempty"`
	Sandboxes             []struct {
		Name        string `json:"name"`
		Identifier  string `json:"identifier"`
		State       string `json:"state"`
		Reason      string `json:"reason"`
		Warning     string `json:"warning"`
		InstalledAt string `json:"installed_at"`
		Agents      []struct {
			Name    string `json:"name"`
			Type    string `json:"type"`
			Version string `json:"version"`
		} `json:"agents"`
	} `json:"sandboxes"`
}

type observation struct {
	Reachable    *bool  `json:"reachable"`
	Reason       string `json:"reason"`
	ManagedState string `json:"managed_state"`
	Platform     *struct {
		OS           string `json:"os"`
		Architecture string `json:"architecture"`
		Version      string `json:"version"`
	} `json:"platform"`
	CPU *struct {
		LogicalCores int `json:"logical_cores"`
	} `json:"cpu"`
	Memory *struct {
		TotalBytes int64 `json:"total_bytes"`
	} `json:"memory"`
	Disk *struct {
		Path       string `json:"path"`
		TotalBytes int64  `json:"total_bytes"`
		FreeBytes  int64  `json:"free_bytes"`
	} `json:"disk"`
}

func hostName(h host) string {
	if h.Name != "" {
		return h.Name
	}
	return h.ID
}

func printHostSummary(h host) {
	fmt.Printf("%s %s %s %s address=%s readiness=%s last observed=%s created=%s updated=%s\n", hostName(h), h.Platform, h.DesiredState, h.ActualState, h.Address, valueOr(h.Readiness, "unknown"), observedText(h), valueOr(h.CreatedAt, "unknown"), valueOr(h.UpdatedAt, "unknown"))
}

func printHost(h host) {
	labels := make([]string, 0, len(h.Labels))
	for key, value := range h.Labels {
		labels = append(labels, key+"="+value)
	}
	sort.Strings(labels)
	fmt.Printf("Name: %s\nKind: %s\nAddress: %s\nPlatform: %s\nDesired state: %s\nActual state: %s\nReadiness: %s\nCreated: %s\nUpdated: %s\nLast checked: %s\nLast observed: %s\n", hostName(h), h.Kind, h.Address, h.Platform, h.DesiredState, h.ActualState, valueOr(h.Readiness, "unknown"), valueOr(h.CreatedAt, "unknown"), valueOr(h.UpdatedAt, "unknown"), valueOr(h.LastCheckedAt, "never"), observedText(h))
	if h.EnrollmentID != "" {
		fmt.Printf("Enrollment ID: %s\nSetup script: clawctl host setup %s\n", h.EnrollmentID, hostName(h))
	}
	if len(labels) > 0 {
		fmt.Printf("Labels: %s\n", strings.Join(labels, ", "))
	}
	printObservation(h.Observation, "Observation")
	if h.LastKnownObservation.Reachable != nil && h.Observation.Reachable != nil && !*h.Observation.Reachable {
		printObservation(h.LastKnownObservation, "Last known observation")
	}
	for _, sandbox := range h.Sandboxes {
		suffix := ""
		if sandbox.Reason != "" {
			suffix += ": " + sandbox.Reason
		}
		if sandbox.InstalledAt != "" {
			suffix += " at " + sandbox.InstalledAt
		}
		fmt.Printf("Sandbox: %s (%s%s)\n", sandbox.Name, sandbox.State, suffix)
		if sandbox.Warning != "" {
			fmt.Printf("  Warning: %s\n", sandbox.Warning)
		}
		if len(sandbox.Agents) == 0 {
			fmt.Println("  Agents: none")
		}
		for _, a := range sandbox.Agents {
			fmt.Printf("  Agent: %s (%s %s)\n", printable(a.Name), a.Type, a.Version)
		}
	}
}

func valueOr(value, fallback string) string {
	if value == "" {
		return fallback
	}
	return value
}
func observedText(h host) string {
	if h.LastObservedAt == "" {
		return "never"
	}
	if h.ObservationAgeSeconds == nil {
		return h.LastObservedAt
	}
	return fmt.Sprintf("%s (%ds ago)", h.LastObservedAt, *h.ObservationAgeSeconds)
}
func printObservation(o observation, label string) {
	if o.Reachable == nil && o.Reason == "" && o.ManagedState == "" {
		return
	}
	parts := []string{}
	if o.Reachable != nil {
		parts = append(parts, fmt.Sprintf("reachable=%t", *o.Reachable))
	}
	if o.Reason != "" {
		parts = append(parts, "reason="+o.Reason)
	}
	if o.ManagedState != "" {
		parts = append(parts, "managed state="+o.ManagedState)
	}
	if o.Platform != nil {
		parts = append(parts, "platform="+o.Platform.OS+"/"+o.Platform.Architecture)
		if o.Platform.Version != "" {
			parts = append(parts, "version="+o.Platform.Version)
		}
	}
	if o.CPU != nil {
		parts = append(parts, fmt.Sprintf("cpu=%d logical cores", o.CPU.LogicalCores))
	}
	if o.Memory != nil {
		parts = append(parts, fmt.Sprintf("memory=%d bytes", o.Memory.TotalBytes))
	}
	if o.Disk != nil {
		parts = append(parts, fmt.Sprintf("disk %s=%d/%d bytes free", o.Disk.Path, o.Disk.FreeBytes, o.Disk.TotalBytes))
	}
	fmt.Printf("%s: %s\n", label, strings.Join(parts, "; "))
}
func checkReason(h host) string {
	if h.Observation.Reason != "" {
		return h.Observation.Reason
	}
	if h.Observation.ManagedState != "" && h.Observation.ManagedState != "present" {
		return "managed state is " + h.Observation.ManagedState
	}
	return "host is " + valueOr(h.Readiness, h.ActualState)
}
func checkFailed(h host) bool {
	return h.Readiness == "unreachable" || h.Readiness == "not_ready" || h.Readiness == "not-ready"
}

type hostDeleteResponse struct {
	Deleted        bool   `json:"deleted"`
	Name           string `json:"name"`
	CleanupCommand string `json:"cleanupCommand"`
}

// deleteHost is deliberately only an authenticated kernel request.  The
// kernel decides whether remote cleanup can run and supplies the operator
// command for a forced/offline deletion; clawctl never reaches the host.
func confirmDeletion(kind, name, confirmation string) {
	if confirmation == "" {
		fmt.Fprintf(os.Stderr, "Type the %s name %q to confirm deletion: ", kind, name)
		line, err := bufio.NewReader(os.Stdin).ReadString('\n')
		if err != nil && len(line) == 0 {
			fail("read deletion confirmation: %v", err)
		}
		confirmation = strings.TrimSpace(line)
	}
	// A name's format characters are prompted for as escapes, so those are accepted too.
	if confirmation != name && confirmation != printable(name) {
		fail("%s deletion declined: confirmation must exactly match %q", kind, name)
	}
}

func deleteHost(c *client, ref, confirmation string, force bool) {
	current := getHost(c, ref)
	name := hostName(current)
	sandboxes := make([]string, 0, len(current.Sandboxes))
	for _, item := range current.Sandboxes {
		sandboxes = append(sandboxes, item.Identifier)
	}
	sort.Strings(sandboxes)
	if len(sandboxes) > 0 {
		if force {
			fmt.Fprintf(os.Stderr, "Sandbox associations to forget on %s: %s\n", name, strings.Join(sandboxes, ", "))
		} else {
			fmt.Fprintf(os.Stderr, "Sandboxes to uninstall from %s: %s\n", name, strings.Join(sandboxes, ", "))
		}
	}
	confirmDeletion("host", name, confirmation)

	path := "/api/hosts/" + url.PathEscape(valueOr(current.ID, ref))
	deadline := hostDeleteTimeout + time.Duration(len(sandboxes))*uninstallAllowance
	if force {
		path += "?force=true"
		deadline = hostDeleteTimeout
	}
	r := mustReachWithin(c, http.MethodDelete, path, map[string]any{"sandboxes": sandboxes}, true, deadline)
	if r.StatusCode != http.StatusOK {
		fail("host deletion failed: %s", message(r))
	}
	defer r.Body.Close()
	var body hostDeleteResponse
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		fail("read host deletion response: %v", err)
	}
	if !body.Deleted || body.Name != name {
		fail("host deletion returned a malformed response")
	}
	if force && body.CleanupCommand == "" {
		fail("host deletion returned a malformed response: forced deletion is missing cleanup command")
	}
	fmt.Printf("Deleted host: %s\n", body.Name)
	if body.CleanupCommand != "" {
		fmt.Printf("Operator cleanup command:\n%s\n", body.CleanupCommand)
	}
}

// hostPatch is deliberately only an HTTP representation. Host updates, identity
// verification, key creation, and all remote work remain kernel-owned.
type hostPatch struct {
	Name              *string            `json:"name,omitempty"`
	Address           *string            `json:"address,omitempty"`
	Labels            *map[string]string `json:"labels,omitempty"`
	ConfirmIdentity   string             `json:"confirmIdentity,omitempty"`
	ConfirmationToken string             `json:"confirmationToken,omitempty"`
}

type identityConflict struct {
	Error             string            `json:"error"`
	Candidate         map[string]string `json:"candidate"`
	ConfirmationToken string            `json:"confirmationToken"`
}

func getHost(c *client, name string) host {
	r := mustReach(c, http.MethodGet, "/api/hosts/"+url.PathEscape(name), nil, true)
	if r.StatusCode != http.StatusOK {
		fail("host describe failed: %s", message(r))
	}
	defer r.Body.Close()
	var body struct {
		Host host `json:"host"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil || hostName(body.Host) == "" {
		fail("read host description: %v", err)
	}
	return body.Host
}

func confirmHostIdentity(name string, candidate map[string]string) string {
	if address := candidate["address"]; address != "" {
		fmt.Fprintf(os.Stderr, "Proposed address: %s\n", address)
	}
	if identity := candidate["machine_identity"]; identity != "" {
		fmt.Fprintf(os.Stderr, "Candidate machine identity: %s\n", identity)
	}
	if platform := candidate["platform"]; platform != "" {
		fmt.Fprintf(os.Stderr, "Candidate platform: %s\n", platform)
	}
	fmt.Fprintf(os.Stderr, "Machine identity changed. Type the host name %q to confirm this is the intended machine: ", name)
	line, err := bufio.NewReader(os.Stdin).ReadString('\n')
	if err != nil && len(line) == 0 {
		fail("read identity confirmation: %v", err)
	}
	return strings.TrimSpace(line)
}

func patchHost(c *client, name string, patch hostPatch) {
	r := mustReach(c, http.MethodPatch, "/api/hosts/"+url.PathEscape(name), patch, true)
	if r.StatusCode == http.StatusConflict {
		var conflict identityConflict
		_ = json.NewDecoder(r.Body).Decode(&conflict)
		r.Body.Close()
		if patch.ConfirmationToken != "" {
			fail("host update rejected: %s", valueOr(conflict.Error, "machine identity changed"))
		}
		confirmed := patch.ConfirmIdentity
		if confirmed == "" {
			confirmed = confirmHostIdentity(name, conflict.Candidate)
		}
		if confirmed != name {
			fail("host update rejected: identity confirmation must exactly match %q", name)
		}
		patch.ConfirmIdentity, patch.ConfirmationToken = confirmed, conflict.ConfirmationToken
		patchHost(c, name, patch)
		return
	}
	if r.StatusCode != http.StatusOK {
		fail("host update rejected: %s", message(r))
	}
	defer r.Body.Close()
	var body struct {
		Host host `json:"host"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil || hostName(body.Host) == "" {
		fail("read host update response: %v", err)
	}
	printHost(body.Host)
}

func startHostOperation(c *client, name, action string) {
	r := mustReach(c, http.MethodPost, "/api/hosts/"+url.PathEscape(name)+"/"+action, map[string]any{}, true)
	if r.StatusCode != http.StatusAccepted {
		fail("%s failed: %s", action, message(r))
	}
	defer r.Body.Close()
	var body struct {
		ID        string `json:"id"`
		Operation struct {
			ID string `json:"id"`
		} `json:"operation"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		fail("read %s response: %v", action, err)
	}
	if body.ID == "" {
		body.ID = body.Operation.ID
	}
	if body.ID == "" {
		fail("read %s response: missing operation id", action)
	}
	followOperation(c, name, body.ID)
}

// setupInstruction says who runs a host's setup script and what it does.
func setupInstruction(address, account string) string {
	if host, port, err := net.SplitHostPort(address); err == nil {
		address = host + " (port " + port + ")"
	}
	return fmt.Sprintf("Sign in to %s yourself, with your own account that can use sudo, and run this script once. It creates the %s account and lets Clawrium sign in to it with a key. Then come back and validate the host.", address, valueOr(account, "clawrium"))
}

// parseHostCreate retains the previous one-hostname operator form while also
// accepting a distinct record name and already-qualified address. The kernel
// owns setup and SSH material; the client only forwards declared metadata.
func parseHostCreate(args []string) (name, address, user string, labels map[string]string, err error) {
	labels = map[string]string{}
	var positional []string
	port, alias := 0, ""
	user = "clawrium"
	for i := 0; i < len(args); i++ {
		a := args[i]
		if !strings.HasPrefix(a, "-") {
			positional = append(positional, a)
			continue
		}
		if a == "--description" {
			i++
			if i >= len(args) || args[i] == "" {
				return "", "", "", nil, errors.New("--description requires a value")
			}
			labels["description"] = args[i]
			continue
		}
		if a == "--label" {
			i++
			if i >= len(args) {
				return "", "", "", nil, errors.New("--label requires KEY=VALUE")
			}
			pair := strings.SplitN(args[i], "=", 2)
			if len(pair) != 2 || pair[0] == "" || pair[1] == "" {
				return "", "", "", nil, errors.New("--label requires KEY=VALUE")
			}
			labels[pair[0]] = pair[1]
			continue
		}
		if a != "--port" && a != "-p" && a != "--user" && a != "-u" && a != "--alias" && a != "-a" {
			return "", "", "", nil, fmt.Errorf("unknown option %s", a)
		}
		i++
		if i >= len(args) || args[i] == "" {
			return "", "", "", nil, fmt.Errorf("%s requires a value", a)
		}
		switch a {
		case "--port", "-p":
			port, err = strconv.Atoi(args[i])
			if err != nil || port < 1 || port > 65535 {
				return "", "", "", nil, errors.New("--port must be between 1 and 65535")
			}
		case "--user", "-u":
			user = args[i]
		case "--alias", "-a":
			alias = args[i]
		}
	}
	if len(positional) == 1 {
		name = positional[0]
		if alias != "" {
			name = alias
		}
		address = positional[0]
		if port != 0 {
			address = net.JoinHostPort(strings.TrimSuffix(strings.TrimPrefix(address, "["), "]"), strconv.Itoa(port))
		}
		return name, address, user, labels, nil
	}
	if len(positional) == 2 {
		if alias != "" {
			return "", "", "", nil, errors.New("--alias is only valid with the one-hostname form")
		}
		return positional[0], positional[1], user, labels, nil
	}
	return "", "", "", nil, errors.New("usage: host create <host> [--port N] [--user ACCOUNT] [--alias NAME] [--description TEXT] [--label KEY=VALUE]")
}

func followOperation(c *client, name, operationID string) {
	follow := *c.http
	follow.Timeout = 0
	req, err := http.NewRequest(http.MethodGet, c.base+"/api/hosts/"+url.PathEscape(name)+"/logs/"+url.PathEscape(operationID)+"/follow", nil)
	if err != nil {
		fail("follow operation: %v", err)
	}
	req.Header.Set("Cookie", "clawrium_session="+c.token)
	stream, err := follow.Do(req)
	if err != nil {
		fail("follow operation: %v", err)
	}
	if stream.StatusCode != http.StatusOK {
		fail("follow operation: %s", message(stream))
	}
	defer stream.Body.Close()
	scanner := bufio.NewScanner(stream.Body)
	scanner.Buffer(make([]byte, 1024), 65536)
	complete, succeeded, event := false, false, "message"
	for scanner.Scan() {
		line := scanner.Text()
		if strings.HasPrefix(line, "event: ") {
			event = strings.TrimPrefix(line, "event: ")
			continue
		}
		if !strings.HasPrefix(line, "data: ") {
			continue
		}
		payload := strings.TrimPrefix(line, "data: ")
		if event == "complete" {
			var v struct {
				Status string `json:"status"`
				Error  string `json:"error"`
			}
			_ = json.Unmarshal([]byte(payload), &v)
			complete, succeeded = true, v.Status == "succeeded"
			if !succeeded && v.Error != "" {
				fmt.Fprintln(os.Stderr, "clawctl: "+v.Error)
			}
		} else {
			var v struct {
				Line string `json:"line"`
			}
			if json.Unmarshal([]byte(payload), &v) == nil && v.Line != "" {
				fmt.Println(v.Line)
			}
		}
		event = "message"
	}
	if err := scanner.Err(); err != nil {
		fail("follow operation: %v", err)
	}
	if !complete || !succeeded {
		fail("operation did not succeed")
	}
}

func validHealth(h health) bool {
	return h.Status == "healthy" && h.Version != "" && h.Database != ""
}

func validSession(res *http.Response) bool {
	var body struct {
		Status string `json:"status"`
	}
	return json.NewDecoder(io.LimitReader(res.Body, 8192)).Decode(&body) == nil && body.Status == "signed in"
}

func usage(w io.Writer) {
	fmt.Fprint(w, `Usage: clawctl <command>

Commands:
  server set <URL> [--ca-file PEM] select the Clawrium server
  sign-in [--password-stdin]  sign in as the sole admin (username is admin)
  sign-out               revoke this local session
  status                 show server, versions, session, and database state
  password change [--password-stdin]  change the admin password
  host create <host> [--port N] [--user ACCOUNT] [--alias NAME] [--description TEXT] [--label KEY=VALUE]
  host create <name> <HOST[:PORT]> [--user ACCOUNT] [--description TEXT] [--label KEY=VALUE]
                              save a host and print the setup script you run on it once;
                              ACCOUNT (default clawrium) is created for Clawrium
  host setup <name>           print that script again
  host validate <name> [enrollment-id] verify a prepared host without registering it
  host initialize <name> [enrollment-id]
                              complete enrollment (with an ID), or retry and follow it
  host edit <name> [--name NAME] [--address HOST[:PORT]] [--label KEY=VALUE] [--remove-label KEY] [--confirm-name NAME]
                              update host metadata; changing address verifies machine identity
  host address <name> <HOST[:PORT]> update the host address (legacy shortcut)
  host alias <name> <NAME>      rename the host (legacy shortcut)
  host label <name> set KEY=VALUE|remove KEY
                              change a host label (legacy shortcut)
  host reinitialize <name>      reinitialize the host and follow its log
  host rotate-key <name>        rotate the host SSH key and follow its log
  host delete <name> [--confirm-name NAME] [--force]
                              delete a host; type its exact name to confirm, including with --force
  host follow <name> <operation-id> follow an operation log
  host logs <name>           read that host's operation log
  host get|list              list hosts (legacy format; --json is available on list)
  hosts [--json]             list hosts with readiness and observation time
  host describe <name> [--json] show one host and its observation
  host check <name>          explicitly check a host now
  sandbox get                list sandboxes
  sandbox describe <sandbox> show a sandbox by name or identifier
  sandbox create <name> [--description TEXT] [--label KEY=VALUE] [--max-install-count N]
  sandbox edit <sandbox> [--name TEXT] [--description TEXT] [--label KEY=VALUE] [--max-install-count N] [--replace-keys]
  sandbox install <sandbox> --host <host> install and follow a sandbox operation
  sandbox sync <sandbox> --host <host> sync and follow a sandbox operation
  sandbox uninstall <sandbox> --host <host> uninstall a sandbox from one host and follow it
  sandbox delete <sandbox> [--confirm-name NAME] delete a sandbox after confirming its current host inventory
  sandbox logs <sandbox> [--host <host>] read sandbox operations
  dashboard              show fleet totals and recent activity
  settings get
  settings set default-max-install-count <n>
  provider get [--types]  list providers, or the supported types
  provider describe <provider>
  provider create <name> --type codex-chatgpt --file PATH [--model NAME] [--description TEXT] [--label KEY=VALUE]
  provider create <name> --type codex-api-key|openrouter-api-key|claude-api-key [--model NAME] [--description TEXT] [--label KEY=VALUE]
                              an API key is read from a prompt or standard input; without --model the
                              service's models are listed to pick the default from
  provider edit <provider> [--credential [--file PATH]] [--model NAME] [--description TEXT] [--label KEY=VALUE] [--remove-label KEY]
                              the API key comes from a prompt or standard input
  provider check <provider>   test the stored credential against the service
  provider delete <provider> [--yes]
                              delete a provider and its credential; type its name to confirm, or --yes for scripts
  agent get [--sandbox <sandbox>] list agents
  agent get --types           list agent types and the provider types each accepts
  agent describe <agent>      show an agent by name or identifier
  agent create <name> --type codex|pi|claude-code --sandbox <sandbox> [--provider NAME]... [--default-provider NAME] [--version X.Y.Z] [--description TEXT]
  agent edit <agent> [--name NAME] [--version X.Y.Z] [--description TEXT] [--add-provider NAME]... [--remove-provider NAME]... [--default-provider NAME]
  agent delete <agent> [--yes]
                              delete an agent; type its name to confirm, or --yes for scripts
  version

Setup commands, help, and version are usable before sign-in. Status prints
diagnostics before sign-in but exits nonzero with a sign-in hint.
Passwords are prompted without echo on a terminal; --password-stdin reads secret lines and never accepts passwords as arguments.
`)
}
func fail(format string, a ...any) { fmt.Fprintf(os.Stderr, "clawctl: "+format+"\n", a...); os.Exit(1) }

// normalizeServerURL is the sole server-selection policy.  A base URL is not
// a request URL: paths, queries, fragments, and userinfo would make endpoint
// construction ambiguous or risk credential routing to an unexpected origin.
func normalizeServerURL(raw string) (string, error) {
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || (u.Path != "" && u.Path != "/") {
		return "", errors.New("server URL must be an http(s) URL without credentials, path, query, or fragment")
	}
	u.Path = ""
	return u.String(), nil
}
func newClient(s config.State) (*client, error) {
	if s.Server == "" {
		return nil, errors.New("no server selected; run 'clawctl server set http://127.0.0.1:12000'")
	}
	base, err := normalizeServerURL(s.Server)
	if err != nil {
		return nil, fmt.Errorf("configured server URL is invalid: %w", err)
	}
	transport := http.DefaultTransport.(*http.Transport).Clone()
	if s.CAFile != "" {
		pem, err := os.ReadFile(s.CAFile)
		if err != nil {
			return nil, fmt.Errorf("read private CA file: %w", err)
		}
		roots := x509.NewCertPool()
		if !roots.AppendCertsFromPEM(pem) {
			return nil, errors.New("private CA file contains no certificate")
		}
		transport.TLSClientConfig = &tls.Config{RootCAs: roots, MinVersion: tls.VersionTLS12}
	}
	return &client{base, s.Token, &http.Client{Timeout: timeout, Transport: transport, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}}, nil
}

func privateCA(path string) (string, error) {
	abs, err := filepath.Abs(path)
	if err != nil {
		return "", fmt.Errorf("resolve private CA file: %w", err)
	}
	pem, err := os.ReadFile(abs)
	if err != nil {
		return "", fmt.Errorf("read private CA file: %w", err)
	}
	roots := x509.NewCertPool()
	if !roots.AppendCertsFromPEM(pem) {
		return "", errors.New("private CA file contains no certificate")
	}
	return abs, nil
}
func (c *client) request(ctx context.Context, method, path string, body any, auth bool) (*http.Response, error) {
	var r io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return nil, err
		}
		r = bytes.NewReader(b)
	}
	req, err := http.NewRequestWithContext(ctx, method, c.base+path, r)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Accept", "application/json")
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if auth && c.token != "" {
		req.Header.Set("Cookie", "clawrium_session="+c.token)
	}
	return c.http.Do(req)
}
func message(res *http.Response) string {
	defer res.Body.Close()
	var v struct {
		Error string `json:"error"`
	}
	_ = json.NewDecoder(io.LimitReader(res.Body, 8192)).Decode(&v)
	if v.Error != "" {
		return v.Error
	}
	return res.Status
}
func mustReach(c *client, method, path string, body any, auth bool) *http.Response {
	return mustReachWithin(c, method, path, body, auth, timeout)
}
func mustReachWithin(c *client, method, path string, body any, auth bool, requestTimeout time.Duration) *http.Response {
	// Do not change the shared client: ordinary commands issued afterwards
	// retain their short transport deadline.
	scoped := *c
	httpClient := *c.http
	httpClient.Timeout = requestTimeout
	scoped.http = &httpClient
	res, err := scoped.request(context.Background(), method, path, body, auth)
	if err != nil {
		fail("server %s is unreachable within %s: %v", c.base, requestTimeout, err)
	}
	return res
}

// Sandbox install uses the durable log endpoint rather than a second direct
// connection.  Closing clawctl merely stops this polling loop; the kernel
// operation continues and can be read by any client afterwards.
func followSandbox(c *client, sandbox, host, id, kind string) {
	seen := 0
	for {
		r := mustReach(c, http.MethodGet, "/api/sandboxes/"+url.PathEscape(sandbox)+"/logs?host="+url.QueryEscape(host), nil, true)
		if r.StatusCode != 200 {
			fail("sandbox follow failed: %s", message(r))
		}
		var v struct {
			Operations []sandboxOperation `json:"operations"`
		}
		e := json.NewDecoder(r.Body).Decode(&v)
		r.Body.Close()
		if e != nil {
			fail("read sandbox follow: %v", e)
		}
		for _, o := range v.Operations {
			if o.ID == id {
				for ; seen < len(o.Lines); seen++ {
					fmt.Println(o.Lines[seen])
				}
				if o.Status == "succeeded" {
					if o.Warning != "" {
						fmt.Printf("Warning: %s\n", o.Warning)
					}
					return
				}
				if o.Status == "failed" {
					fail("sandbox %s failed: %s", kind, valueOr(o.Reason, "operation failed"))
				}
				break
			}
		}
		time.Sleep(100 * time.Millisecond)
	}
}
func password(label string, stdin bool) string {
	if stdin {
		b, err := io.ReadAll(io.LimitReader(os.Stdin, 2048))
		if err != nil {
			fail("read password: %v", err)
		}
		return strings.TrimSuffix(strings.TrimSuffix(string(b), "\n"), "\r")
	}
	if !term.IsTerminal(int(os.Stdin.Fd())) {
		fail("%s requires a terminal or --password-stdin", label)
	}
	fmt.Fprint(os.Stderr, label+": ")
	b, err := term.ReadPassword(int(os.Stdin.Fd()))
	fmt.Fprintln(os.Stderr)
	if err != nil {
		fail("read password: %v", err)
	}
	return string(b)
}
func twoPasswords(stdin bool) (string, string) {
	if stdin {
		b, err := io.ReadAll(io.LimitReader(os.Stdin, 4096))
		if err != nil {
			fail("read passwords: %v", err)
		}
		lines := strings.Split(strings.TrimSuffix(string(b), "\n"), "\n")
		if len(lines) != 2 {
			fail("--password-stdin for password change requires current and new passwords on two lines")
		}
		return strings.TrimSuffix(lines[0], "\r"), strings.TrimSuffix(lines[1], "\r")
	}
	return password("Current password", false), password("New password", false)
}
func compatible(client, server string) bool {
	var ay, am, ap, by, bm, bp int
	if _, err := fmt.Sscanf(client, "%d.%d.%d", &ay, &am, &ap); err != nil || fmt.Sprintf("%d.%d.%d", ay, am, ap) != client {
		return false
	}
	if _, err := fmt.Sscanf(server, "%d.%d.%d", &by, &bm, &bp); err != nil || fmt.Sprintf("%d.%d.%d", by, bm, bp) != server {
		return false
	}
	return ay == by && am == bm
}
func Run() {
	args := os.Args[1:]
	if len(args) == 0 || args[0] == "--help" || args[0] == "help" {
		usage(os.Stdout)
		return
	}
	if args[0] == "version" {
		fmt.Println(version.Release)
		return
	}
	if len(args) >= 3 && args[0] == "server" && args[1] == "set" {
		base, err := normalizeServerURL(args[2])
		if err != nil {
			fail("%v", err)
		}
		s, err := config.Load()
		if err != nil {
			fail("config: %v", err)
		}
		s.Server = base
		s.Token = ""
		s.CAFile = ""
		if len(args) == 5 && args[3] == "--ca-file" && args[4] != "" {
			if !strings.HasPrefix(base, "https://") {
				fail("--ca-file requires an https server URL")
			}
			ca, caErr := privateCA(args[4])
			if caErr != nil {
				fail("%v", caErr)
			}
			s.CAFile = ca
		} else if len(args) != 3 {
			usage(os.Stderr)
			os.Exit(2)
		}
		if err := config.Save(s); err != nil {
			fail("save config: %v", err)
		}
		fmt.Println("server selected:", s.Server)
		return
	}
	s, err := config.Load()
	if err != nil {
		fail("config: %v", err)
	}
	c, err := newClient(s)
	if err != nil {
		fail("%v", err)
	}
	if args[0] == "sign-in" {
		stdin := len(args) == 2 && args[1] == "--password-stdin"
		if len(args) > 1 && !stdin {
			usage(os.Stderr)
			os.Exit(2)
		}
		p := password("Admin password", stdin)
		res := mustReach(c, http.MethodPost, "/api/auth/sign-in", map[string]string{"username": "admin", "password": p}, false)
		if res.StatusCode != 200 {
			fail("sign-in failed: %s", message(res))
		}
		newToken := ""
		for _, v := range res.Cookies() {
			if v.Name == "clawrium_session" {
				newToken = v.Value
			}
		}
		res.Body.Close()
		if newToken == "" {
			fail("sign-in failed: server did not issue a session")
		}
		s.Token = newToken
		if err := config.Save(s); err != nil {
			fail("save session: %v", err)
		}
		fmt.Println("signed in")
		return
	}
	if args[0] == "status" {
		hres := mustReach(c, http.MethodGet, "/healthz", nil, false)
		if hres.StatusCode != http.StatusOK {
			fail("health check failed: %s", message(hres))
		}
		var h health
		err := json.NewDecoder(hres.Body).Decode(&h)
		hres.Body.Close()
		if err != nil {
			fail("read health: %v", err)
		}
		if !validHealth(h) {
			fail("health check returned a malformed response")
		}
		session := "signed out"
		if s.Token != "" {
			r := mustReach(c, http.MethodGet, "/api/auth/session", nil, true)
			if r.StatusCode == 200 {
				if !validSession(r) {
					r.Body.Close()
					fail("session check returned a malformed response")
				}
				session = "signed in"
			} else if r.StatusCode == 401 {
				s.Token = ""
				if err := config.Save(s); err != nil {
					fail("clear invalid session: %v", err)
				}
			} else {
				fail("session check failed: %s", message(r))
			}
			r.Body.Close()
		}
		fmt.Printf("Server: %s\nClient version: %s\nServer version: %s\nSession: %s\nDatabase: %s\n", s.Server, version.Release, h.Version, session, h.Database)
		if !compatible(version.Release, h.Version) {
			fmt.Fprintf(os.Stderr, "warning: client %s may be incompatible with server %s\n", version.Release, h.Version)
		}
		if session != "signed in" {
			fmt.Fprintln(os.Stderr, "clawctl: not signed in; run 'clawctl sign-in'")
			os.Exit(1)
		}
		return
	}
	if s.Token == "" {
		fail("not signed in; run 'clawctl sign-in' after selecting a server")
	}
	if args[0] == "agent" {
		runAgent(c, args[1:])
		return
	}
	if args[0] == "provider" {
		runProvider(c, args[1:])
		return
	}
	if len(args) == 2 && args[0] == "sandbox" && args[1] == "get" {
		r := mustReach(c, http.MethodGet, "/api/sandboxes", nil, true)
		if r.StatusCode != 200 {
			fail("sandbox get failed: %s", message(r))
		}
		var v struct {
			Sandboxes []sandbox `json:"sandboxes"`
		}
		if e := json.NewDecoder(r.Body).Decode(&v); e != nil {
			r.Body.Close()
			fail("read sandboxes: %v", e)
		}
		r.Body.Close()
		for _, x := range v.Sandboxes {
			fmt.Printf("%s %s hosts=%d max-install-count=%d\n", x.Name, x.Identifier, len(x.Hosts), x.MaxInstallCount)
		}
		return
	}
	if len(args) == 3 && args[0] == "sandbox" && args[1] == "describe" {
		r := mustReach(c, http.MethodGet, "/api/sandboxes/"+url.PathEscape(args[2]), nil, true)
		if r.StatusCode != 200 {
			fail("sandbox describe failed: %s", message(r))
		}
		var v struct {
			Sandbox sandbox `json:"sandbox"`
		}
		if e := json.NewDecoder(r.Body).Decode(&v); e != nil {
			r.Body.Close()
			fail("read sandbox: %v", e)
		}
		r.Body.Close()
		printSandbox(v.Sandbox)
		return
	}
	if len(args) >= 3 && args[0] == "sandbox" && args[1] == "create" {
		name, description, labels, max, e := sandboxCreateArgs(args[2:])
		if e != nil {
			fail("sandbox create: %v", e)
		}
		r := mustReach(c, http.MethodPost, "/api/sandboxes", map[string]any{"name": name, "description": description, "labels": labels, "max_install_count": max}, true)
		if r.StatusCode != http.StatusCreated {
			fail("sandbox create failed: %s", message(r))
		}
		var v struct {
			Sandbox sandbox `json:"sandbox"`
		}
		if e := json.NewDecoder(r.Body).Decode(&v); e != nil {
			r.Body.Close()
			fail("read sandbox create: %v", e)
		}
		r.Body.Close()
		printSandbox(v.Sandbox)
		return
	}
	if len(args) >= 3 && args[0] == "sandbox" && args[1] == "edit" {
		ref, body, e := sandboxEditArgs(args[2:])
		if e != nil {
			fail("sandbox edit: %v", e)
		}
		r := mustReach(c, http.MethodPut, "/api/sandboxes/"+url.PathEscape(ref), body, true)
		if r.StatusCode != http.StatusOK {
			fail("sandbox edit failed: %s", message(r))
		}
		var v struct {
			Sandbox sandbox `json:"sandbox"`
		}
		if e = json.NewDecoder(r.Body).Decode(&v); e != nil {
			r.Body.Close()
			fail("read sandbox edit: %v", e)
		}
		r.Body.Close()
		printSandbox(v.Sandbox)
		return
	}
	if len(args) == 5 && args[0] == "sandbox" && (args[1] == "install" || args[1] == "sync" || args[1] == "uninstall") && args[3] == "--host" {
		kind := args[1]
		r := mustReach(c, http.MethodPost, "/api/sandboxes/"+url.PathEscape(args[2])+"/"+kind, map[string]string{"host": args[4]}, true)
		if r.StatusCode != http.StatusAccepted {
			fail("sandbox %s failed: %s", kind, message(r))
		}
		var v struct {
			Operation sandboxOperation `json:"operation"`
		}
		if e := json.NewDecoder(r.Body).Decode(&v); e != nil {
			r.Body.Close()
			fail("read sandbox %s: %v", kind, e)
		}
		r.Body.Close()
		fmt.Printf("Operation: %s\n", v.Operation.ID)
		followSandbox(c, valueOr(v.Operation.SandboxIdentifier, args[2]), valueOr(v.Operation.Host, args[4]), v.Operation.ID, kind)
		return
	}
	if len(args) >= 3 && args[0] == "sandbox" && args[1] == "delete" {
		ref := args[2]
		var confirmation string
		if len(args) != 3 {
			if len(args) != 5 || args[3] != "--confirm-name" || args[4] == "" {
				usage(os.Stderr)
				os.Exit(2)
			}
			confirmation = args[4]
		}
		get := mustReach(c, http.MethodGet, "/api/sandboxes/"+url.PathEscape(ref), nil, true)
		if get.StatusCode != http.StatusOK {
			fail("sandbox delete failed: %s", message(get))
		}
		var current struct {
			Sandbox sandbox `json:"sandbox"`
		}
		if e := json.NewDecoder(get.Body).Decode(&current); e != nil {
			get.Body.Close()
			fail("read sandbox delete: %v", e)
		}
		get.Body.Close()
		if current.Sandbox.Name == "" || current.Sandbox.Identifier == "" {
			fail("invalid sandbox description")
		}
		hosts := make([]string, 0, len(current.Sandbox.Hosts))
		for _, h := range current.Sandbox.Hosts {
			hosts = append(hosts, h.Name)
		}
		sort.Strings(hosts)
		if len(hosts) > 0 {
			fmt.Fprintf(os.Stderr, "Uninstall from hosts: %s\n", strings.Join(hosts, ", "))
		} else {
			fmt.Fprintln(os.Stderr, "Hosts: none")
		}
		agents := make([]string, 0, len(current.Sandbox.Agents))
		for _, a := range current.Sandbox.Agents {
			agents = append(agents, a.Name)
		}
		fmt.Fprintf(os.Stderr, "Agents deleted with it: %s\n", valueOr(printable(strings.Join(agents, ", ")), "none"))
		confirmDeletion("sandbox", current.Sandbox.Name, confirmation)
		r := mustReachWithin(c, http.MethodDelete, "/api/sandboxes/"+url.PathEscape(current.Sandbox.Identifier), map[string]any{"confirm_name": current.Sandbox.Name, "hosts": hosts, "agents": agents}, true, hostDeleteTimeout+time.Duration(len(hosts))*uninstallAllowance)
		if r.StatusCode != http.StatusOK {
			fail("sandbox delete failed: %s", message(r))
		}
		r.Body.Close()
		fmt.Printf("Deleted sandbox: %s\n", current.Sandbox.Name)
		return
	}
	if len(args) >= 3 && len(args) <= 5 && args[0] == "sandbox" && args[1] == "logs" {
		path := "/api/sandboxes/" + url.PathEscape(args[2]) + "/logs"
		if len(args) == 5 && args[3] == "--host" {
			path += "?host=" + url.QueryEscape(args[4])
		} else if len(args) != 3 {
			usage(os.Stderr)
			os.Exit(2)
		}
		r := mustReach(c, http.MethodGet, path, nil, true)
		if r.StatusCode != 200 {
			fail("sandbox logs failed: %s", message(r))
		}
		var v struct {
			Operations []sandboxOperation `json:"operations"`
		}
		if e := json.NewDecoder(r.Body).Decode(&v); e != nil {
			r.Body.Close()
			fail("read sandbox logs: %v", e)
		}
		r.Body.Close()
		for _, o := range v.Operations {
			fmt.Printf("%s %s %s\n", o.ID, o.Status, o.Reason)
			printEntries(o.Entries, o.Lines)
		}
		return
	}
	if len(args) == 1 && args[0] == "dashboard" {
		r := mustReach(c, http.MethodGet, "/api/dashboard", nil, true)
		defer r.Body.Close()
		if r.StatusCode != 200 {
			fail("dashboard failed: %s", message(r))
		}
		var v dashboardSummary
		if e := json.NewDecoder(r.Body).Decode(&v); e != nil {
			fail("read dashboard: %v", e)
		}
		v.print(os.Stdout)
		return
	}
	if len(args) == 2 && args[0] == "settings" && args[1] == "get" {
		r := mustReach(c, http.MethodGet, "/api/settings", nil, true)
		if r.StatusCode != 200 {
			fail("settings get failed: %s", message(r))
		}
		var v struct {
			DefaultMaxInstallCount int `json:"default_max_install_count"`
			OperationLimit         int `json:"operation_limit"`
			GUIPort                int `json:"gui_port"`
		}
		if e := json.NewDecoder(r.Body).Decode(&v); e != nil {
			r.Body.Close()
			fail("read settings: %v", e)
		}
		r.Body.Close()
		fmt.Printf("Default max install count: %d\n", v.DefaultMaxInstallCount)
		if v.OperationLimit > 0 {
			fmt.Printf("Concurrent host operations: %d\n", v.OperationLimit)
		}
		if v.GUIPort > 0 {
			fmt.Printf("GUI port: %d\n", v.GUIPort)
		}
		return
	}
	if len(args) == 4 && args[0] == "settings" && args[1] == "set" && args[2] == "default-max-install-count" {
		n, e := strconv.Atoi(args[3])
		if e != nil || n < 1 {
			fail("settings set: default max install count must be a whole number of 1 or more")
		}
		r := mustReach(c, http.MethodPut, "/api/settings", map[string]int{"default_max_install_count": n}, true)
		if r.StatusCode != 200 {
			fail("settings set failed: %s", message(r))
		}
		r.Body.Close()
		fmt.Printf("Default max install count: %d\n", n)
		return
	}
	if len(args) == 4 && args[0] == "host" && args[1] == "enroll" && args[3] == "ubuntu/x86_64" {
		r := mustReach(c, http.MethodPost, "/api/hosts/enroll", map[string]string{"id": args[2], "platform": args[3]}, true)
		if r.StatusCode != http.StatusCreated {
			fail("host enrollment failed: %s", message(r))
		}
		r.Body.Close()
		fmt.Println("host enrolled:", args[2])
		return
	}
	if len(args) >= 2 && args[0] == "host" && args[1] == "create" {
		name, address, user, labels, err := parseHostCreate(args[2:])
		if err != nil {
			fail("host create: %v", err)
		}
		r := mustReach(c, http.MethodPost, "/api/hosts/setup", map[string]any{"name": name, "address": address, "user": user, "labels": labels}, true)
		if r.StatusCode != http.StatusCreated {
			fail("host setup failed: %s", message(r))
		}
		var v struct {
			EnrollmentID string `json:"enrollment_id"`
			Setup        string `json:"setup"`
			ExpiresAt    string `json:"expires_at"`
		}
		if err := json.NewDecoder(r.Body).Decode(&v); err != nil {
			r.Body.Close()
			fail("read host setup response: %v", err)
		}
		r.Body.Close()
		if v.EnrollmentID == "" || v.Setup == "" {
			fail("host setup returned a malformed response")
		}
		fmt.Println(setupInstruction(address, user))
		fmt.Printf("Run this setup script on %s:\n%s\n\nEnrollment ID: %s\n", name, v.Setup, v.EnrollmentID)
		fmt.Printf("The host is saved. Print the script again with: clawctl host setup %s\n", name)
		if v.ExpiresAt != "" {
			fmt.Printf("Expires at: %s\n", v.ExpiresAt)
		}
		fmt.Printf("Then run: clawctl host validate %s %s\n", name, v.EnrollmentID)
		return
	}
	if len(args) == 3 && args[0] == "host" && args[1] == "setup" {
		h := getHost(c, args[2])
		if h.Setup == "" {
			fail("host setup: %s is already set up", args[2])
		}
		// Instructions go to stderr so that stdout is the script alone.
		fmt.Fprintln(os.Stderr, setupInstruction(h.Address, h.Account))
		fmt.Println(h.Setup)
		return
	}
	if (len(args) == 3 || len(args) == 4) && args[0] == "host" && args[1] == "validate" {
		body := map[string]string{}
		if len(args) == 4 {
			body["enrollment_id"] = args[3]
		}
		r := mustReach(c, http.MethodPost, "/api/hosts/"+url.PathEscape(args[2])+"/validate", body, true)
		if r.StatusCode != http.StatusOK {
			fail("host validation failed: %s", message(r))
		}
		var v struct {
			Host host `json:"host"`
		}
		if err := json.NewDecoder(r.Body).Decode(&v); err != nil {
			r.Body.Close()
			fail("read host validation response: %v", err)
		}
		r.Body.Close()
		if v.Host.Name == "" && v.Host.ID == "" {
			fail("host validation returned a malformed response")
		}
		printHost(v.Host)
		return
	}
	if len(args) == 3 && args[0] == "host" && args[1] == "logs" {
		r := mustReach(c, http.MethodGet, "/api/hosts/"+args[2]+"/logs", nil, true)
		if r.StatusCode != http.StatusOK {
			fail("host logs failed: %s", message(r))
		}
		var v struct {
			ID         string `json:"id"`
			Operations []struct {
				ID         string     `json:"id"`
				Type       string     `json:"type"`
				Status     string     `json:"status"`
				StartedAt  time.Time  `json:"started_at"`
				DurationMS int64      `json:"duration_ms"`
				Lines      []string   `json:"lines"`
				Entries    []logEntry `json:"entries"`
			} `json:"operations"`
			SandboxOperations []struct {
				sandboxOperation
				Sandbox    string     `json:"sandbox"`
				Type       string     `json:"type"`
				StartedAt  *time.Time `json:"started_at"`
				FinishedAt *time.Time `json:"finished_at"`
			} `json:"sandbox_operations"`
		}
		if err := json.NewDecoder(r.Body).Decode(&v); err != nil {
			r.Body.Close()
			fail("read host logs: %v", err)
		}
		r.Body.Close()
		for _, o := range v.Operations {
			fmt.Printf("%s %s %s %s %dms\n", o.ID, o.Type, o.Status, o.StartedAt.Format(time.RFC3339), o.DurationMS)
			printEntries(o.Entries, o.Lines)
		}
		for _, o := range v.SandboxOperations {
			started, took := "-", "-"
			if o.StartedAt != nil {
				started = o.StartedAt.Format(time.RFC3339)
				if o.FinishedAt != nil {
					took = fmt.Sprintf("%dms", o.FinishedAt.Sub(*o.StartedAt).Milliseconds())
				}
			}
			fmt.Printf("%s sandbox %s %s %s %s %s %s\n", o.ID, o.Sandbox, o.Type, o.Status, started, took, o.Reason)
			printEntries(o.Entries, o.Lines)
		}
		return
	}
	listJSON := (len(args) == 3 && args[0] == "host" && args[1] == "list" && args[2] == "--json") || (len(args) == 2 && args[0] == "hosts" && args[1] == "--json")
	if (len(args) == 1 && args[0] == "hosts") || listJSON || (len(args) == 2 && args[0] == "host" && (args[1] == "get" || args[1] == "list")) {
		r := mustReach(c, http.MethodGet, "/api/hosts", nil, true)
		if r.StatusCode != http.StatusOK {
			fail("host get failed: %s", message(r))
		}
		var v struct {
			Hosts []host `json:"hosts"`
		}
		if err := json.NewDecoder(r.Body).Decode(&v); err != nil {
			r.Body.Close()
			fail("read hosts: %v", err)
		}
		r.Body.Close()
		if listJSON {
			if err := json.NewEncoder(os.Stdout).Encode(v); err != nil {
				fail("write host list: %v", err)
			}
			return
		}
		legacyGet := len(args) == 2 && args[0] == "host" && args[1] == "get"
		for _, h := range v.Hosts {
			if legacyGet {
				fmt.Printf("%s %s\n", hostName(h), h.Platform)
			} else {
				printHostSummary(h)
			}
		}
		return
	}
	describeJSON := len(args) == 4 && args[0] == "host" && args[1] == "describe" && args[3] == "--json"
	if (len(args) == 3 || describeJSON) && args[0] == "host" && args[1] == "describe" {
		r := mustReach(c, http.MethodGet, "/api/hosts/"+url.PathEscape(args[2]), nil, true)
		if r.StatusCode != http.StatusOK {
			fail("host describe failed: %s", message(r))
		}
		var v struct {
			Host host `json:"host"`
		}
		if err := json.NewDecoder(r.Body).Decode(&v); err != nil {
			r.Body.Close()
			fail("read host description: %v", err)
		}
		r.Body.Close()
		if v.Host.Name == "" && v.Host.ID == "" {
			fail("host describe returned a malformed response")
		}
		if describeJSON {
			if err := json.NewEncoder(os.Stdout).Encode(v); err != nil {
				fail("write host description: %v", err)
			}
		} else {
			printHost(v.Host)
		}
		return
	}
	if len(args) == 3 && args[0] == "host" && args[1] == "check" {
		r := mustReachWithin(c, http.MethodPost, "/api/hosts/"+url.PathEscape(args[2])+"/check", nil, true, hostCheckTimeout)
		if r.StatusCode != http.StatusOK {
			fail("host check failed: %s", message(r))
		}
		var v struct {
			Host host `json:"host"`
		}
		if err := json.NewDecoder(r.Body).Decode(&v); err != nil {
			r.Body.Close()
			fail("read host check response: %v", err)
		}
		r.Body.Close()
		if v.Host.Name == "" && v.Host.ID == "" {
			fail("host check returned a malformed response")
		}
		printHost(v.Host)
		if checkFailed(v.Host) {
			fail("host check: %s; last known state: %s", checkReason(v.Host), observedText(v.Host))
		}
		return
	}
	if len(args) == 3 && args[0] == "host" && (args[1] == "reinitialize" || args[1] == "rotate-key") {
		startHostOperation(c, args[2], args[1])
		return
	}
	if len(args) >= 3 && args[0] == "host" && args[1] == "delete" {
		name := args[2]
		confirmation, force := "", false
		for i := 3; i < len(args); i++ {
			switch args[i] {
			case "--confirm-name":
				i++
				if i >= len(args) || args[i] == "" {
					fail("host delete: --confirm-name requires the host name")
				}
				confirmation = args[i]
			case "--force":
				force = true
			default:
				fail("host delete: unknown option %s", args[i])
			}
		}
		deleteHost(c, name, confirmation, force)
		return
	}
	if len(args) >= 3 && args[0] == "host" && args[1] == "edit" {
		name := args[2]
		patch := hostPatch{}
		labelsChanged := false
		labels := map[string]string{}
		for i := 3; i < len(args); i++ {
			switch args[i] {
			case "--name":
				i++
				if i >= len(args) || args[i] == "" {
					fail("host edit: --name requires a value")
				}
				patch.Name = &args[i]
			case "--address":
				i++
				if i >= len(args) || args[i] == "" {
					fail("host edit: --address requires HOST[:PORT]")
				}
				patch.Address = &args[i]
			case "--confirm-name":
				i++
				if i >= len(args) || args[i] == "" {
					fail("host edit: --confirm-name requires the current host name")
				}
				patch.ConfirmIdentity = args[i]
			case "--label", "--remove-label":
				if !labelsChanged {
					for key, value := range getHost(c, name).Labels {
						labels[key] = value
					}
					labelsChanged = true
				}
				i++
				if i >= len(args) || args[i] == "" {
					fail("host edit: %s requires a value", args[i-1])
				}
				if args[i-1] == "--label" {
					pair := strings.SplitN(args[i], "=", 2)
					if len(pair) != 2 || pair[0] == "" || pair[1] == "" {
						fail("host edit: --label requires KEY=VALUE")
					}
					labels[pair[0]] = pair[1]
				} else {
					delete(labels, args[i])
				}
			default:
				fail("host edit: unknown option %s", args[i])
			}
		}
		if patch.Name == nil && patch.Address == nil && !labelsChanged {
			fail("host edit: provide an update")
		}
		if labelsChanged {
			patch.Labels = &labels
		}
		patchHost(c, name, patch)
		return
	}
	if len(args) == 4 && args[0] == "host" && args[1] == "address" {
		patchHost(c, args[2], hostPatch{Address: &args[3]})
		return
	}
	if len(args) == 4 && args[0] == "host" && args[1] == "alias" {
		patchHost(c, args[2], hostPatch{Name: &args[3]})
		return
	}
	if len(args) == 5 && args[0] == "host" && args[1] == "label" && (args[3] == "set" || args[3] == "remove") {
		h := getHost(c, args[2])
		labels := h.Labels
		if labels == nil {
			labels = map[string]string{}
		}
		if args[3] == "set" {
			pair := strings.SplitN(args[4], "=", 2)
			if len(pair) != 2 || pair[0] == "" || pair[1] == "" {
				fail("host label: set requires KEY=VALUE")
			}
			labels[pair[0]] = pair[1]
		} else {
			delete(labels, args[4])
		}
		patchHost(c, args[2], hostPatch{Labels: &labels})
		return
	}
	if (len(args) == 3 || len(args) == 4) && args[0] == "host" && args[1] == "initialize" {
		path, body := "/api/hosts/"+url.PathEscape(args[2])+"/operations", any(nil)
		if len(args) == 4 {
			path, body = "/api/hosts/"+url.PathEscape(args[2])+"/initialize", map[string]string{"enrollment_id": args[3]}
		}
		r := mustReach(c, http.MethodPost, path, body, true)
		if r.StatusCode != http.StatusAccepted {
			fail("initialize failed: %s", message(r))
		}
		var o struct {
			ID        string `json:"id"`
			Operation struct {
				ID string `json:"id"`
			} `json:"operation"`
		}
		if err := json.NewDecoder(r.Body).Decode(&o); err != nil {
			r.Body.Close()
			fail("read initialize response: %v", err)
		}
		r.Body.Close()
		if o.ID == "" {
			o.ID = o.Operation.ID
		}
		if o.ID == "" {
			fail("read initialize response: missing operation id")
		}
		followOperation(c, args[2], o.ID)
		return
	}
	if len(args) == 4 && args[0] == "host" && args[1] == "follow" {
		followOperation(c, args[2], args[3])
		return
	}
	if args[0] == "sign-out" && len(args) == 1 {
		r := mustReach(c, http.MethodPost, "/api/auth/logout", nil, true)
		if r.StatusCode == 401 {
			fail("session is invalid or expired; run 'clawctl sign-in'")
		}
		if r.StatusCode != 200 {
			fail("sign-out failed: %s", message(r))
		}
		r.Body.Close()
		s.Token = ""
		if err := config.Save(s); err != nil {
			fail("clear session: %v", err)
		}
		fmt.Println("signed out")
		return
	}
	if len(args) >= 2 && args[0] == "password" && args[1] == "change" {
		stdin := len(args) == 3 && args[2] == "--password-stdin"
		if len(args) != 2 && !stdin {
			usage(os.Stderr)
			os.Exit(2)
		}
		current, next := twoPasswords(stdin)
		r := mustReach(c, http.MethodPost, "/api/auth/password", map[string]string{"current_password": current, "new_password": next}, true)
		if r.StatusCode == 401 {
			fail("password change failed: %s; run 'clawctl sign-in' if the session expired", message(r))
		}
		if r.StatusCode != 200 {
			fail("password change failed: %s", message(r))
		}
		r.Body.Close()
		fmt.Println("password changed")
		return
	}
	usage(os.Stderr)
	os.Exit(2)
}
