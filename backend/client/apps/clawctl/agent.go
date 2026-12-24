// The agent commands. clawctl only speaks to the kernel's HTTP interface; the
// kernel decides what an agent may be and what a change means for its sandbox.
package clawctl

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"strings"
)

type agentType struct {
	Type           string   `json:"type"`
	Label          string   `json:"label"`
	DefaultVersion string   `json:"default_version"`
	ProviderTypes  []string `json:"provider_types"`
	Creatable      bool     `json:"creatable"`
}
type agentHost struct {
	Name    string `json:"name"`
	State   string `json:"state"`
	Reason  string `json:"reason"`
	Warning string `json:"warning"`
}
type agent struct {
	Name            string `json:"name"`
	Identifier      string `json:"identifier"`
	Type            string `json:"type"`
	Version         string `json:"version"`
	Description     string `json:"description"`
	State           string `json:"state"`
	StateReason     string `json:"state_reason"`
	DefaultProvider string `json:"default_provider"`
	Sandbox         struct {
		Name       string `json:"name"`
		Identifier string `json:"identifier"`
	} `json:"sandbox"`
	Providers []struct {
		Name    string `json:"name"`
		Type    string `json:"type"`
		Default bool   `json:"default"`
		Removed bool   `json:"removed"`
		Model   string `json:"model"`
		Status  string `json:"status"`
	} `json:"providers"`
	Hosts []agentHost `json:"hosts"`
}

type syncNeeded struct {
	Host    string `json:"host"`
	Command string `json:"command"`
}

// agentReply is an agent with the hosts a change left waiting for a sync.
type agentReply struct {
	Agent     agent        `json:"agent"`
	NeedsSync []syncNeeded `json:"needs_sync"`
}

type agentDelete struct {
	ConfirmName string   `json:"confirm_name"`
	Hosts       []string `json:"hosts"`
}

type agentCreate struct {
	Name            string   `json:"name"`
	Type            string   `json:"type"`
	Sandbox         string   `json:"sandbox"`
	Version         string   `json:"version,omitempty"`
	Description     string   `json:"description,omitempty"`
	Providers       []string `json:"providers,omitempty"`
	DefaultProvider string   `json:"default_provider,omitempty"`
}

type agentEdit struct {
	Name            *string  `json:"name,omitempty"`
	Version         *string  `json:"version,omitempty"`
	Description     *string  `json:"description,omitempty"`
	AddProviders    []string `json:"add_providers,omitempty"`
	RemoveProviders []string `json:"remove_providers,omitempty"`
	DefaultProvider string   `json:"default_provider,omitempty"`
}

// flags walks "--flag value" pairs; set refuses a flag it does not know.
func flags(args []string, set func(flag, value string) error) error {
	for i := 0; i < len(args); i += 2 {
		value := ""
		if i+1 < len(args) {
			value = args[i+1]
		}
		if err := set(args[i], value); err != nil {
			return err
		}
		// An empty description clears it; every other flag needs a value.
		if value == "" && (args[i] != "--description" || i+1 >= len(args)) {
			return fmt.Errorf("%s requires a value", args[i])
		}
	}
	return nil
}

func agentCreateArgs(args []string) (agentCreate, error) {
	var request agentCreate
	if len(args) == 0 || strings.HasPrefix(args[0], "-") {
		return request, errors.New("name is required")
	}
	request.Name = args[0]
	err := flags(args[1:], func(flag, value string) error {
		switch flag {
		case "--type":
			request.Type = value
		case "--sandbox":
			request.Sandbox = value
		case "--version":
			request.Version = value
		case "--description":
			request.Description = value
		case "--provider":
			request.Providers = append(request.Providers, value)
		case "--default-provider":
			request.DefaultProvider = value
		default:
			return fmt.Errorf("unknown option %s", flag)
		}
		return nil
	})
	if err == nil && request.Type == "" {
		err = errors.New("--type is required")
	}
	if err == nil && request.Sandbox == "" {
		err = errors.New("--sandbox is required")
	}
	return request, err
}

func agentEditArgs(args []string) (string, agentEdit, error) {
	var request agentEdit
	if len(args) == 0 || strings.HasPrefix(args[0], "-") {
		return "", request, errors.New("agent is required")
	}
	err := flags(args[1:], func(flag, value string) error {
		switch flag {
		case "--name":
			request.Name = &value
		case "--version":
			request.Version = &value
		case "--description":
			request.Description = &value
		case "--add-provider":
			request.AddProviders = append(request.AddProviders, value)
		case "--remove-provider":
			request.RemoveProviders = append(request.RemoveProviders, value)
		case "--default-provider":
			request.DefaultProvider = value
		case "--sandbox":
			return errors.New("an agent cannot be moved to another sandbox")
		default:
			return fmt.Errorf("unknown option %s", flag)
		}
		return nil
	})
	if err == nil && len(args) == 1 {
		err = errors.New("provide --name, --version, --description, --add-provider, --remove-provider or --default-provider")
	}
	return args[0], request, err
}

// stateText is an agent's state with its reason, wherever an agent is printed.
func stateText(state, reason string) string {
	if reason == "" {
		return state
	}
	return state + " (" + reason + ")"
}

// hostSummary counts the states of an agent's sandbox on its hosts.
func hostSummary(hosts []agentHost) string {
	count := map[string]int{}
	for _, h := range hosts {
		count[h.State]++
	}
	var parts []string
	for _, state := range []string{"installed", "installing", "configured", "failed"} {
		if count[state] > 0 {
			parts = append(parts, fmt.Sprintf("%d %s", count[state], state))
		}
	}
	return valueOr(strings.Join(parts, ", "), "no hosts")
}

func printAgent(a agent) {
	fmt.Printf("Name: %s\nIdentifier: %s\nType: %s\nVersion: %s\nDescription: %s\nState: %s\nSandbox: %s (%s)\nDefault provider: %s\n",
		printable(a.Name), a.Identifier, a.Type, a.Version, valueOr(a.Description, "none"), stateText(a.State, a.StateReason),
		a.Sandbox.Name, a.Sandbox.Identifier, valueOr(printable(a.DefaultProvider), "none"))
	if len(a.Providers) == 0 {
		fmt.Println("Warning: this agent has no provider")
	}
	for _, p := range a.Providers {
		line := fmt.Sprintf("Provider: %s (%s)", printable(p.Name), p.Type)
		if p.Default {
			line += " (default)"
		}
		if p.Removed {
			line += " (deleted)"
		}
		if p.Model != "" {
			line += " model " + printable(p.Model) + ", status " + valueOr(p.Status, "not tested")
		}
		fmt.Println(line)
	}
	fmt.Printf("Sandbox on hosts: %s\n", hostSummary(a.Hosts))
	for _, h := range a.Hosts {
		suffix := ""
		if h.Reason != "" {
			suffix = ": " + h.Reason
		}
		fmt.Printf("Host: %s (%s%s)\n", h.Name, h.State, suffix)
		if h.Warning != "" {
			fmt.Printf("Warning on %s: %s\n", h.Name, h.Warning)
		}
	}
}

func printSyncNeeded(hosts []syncNeeded) {
	for _, h := range hosts {
		fmt.Printf("Needs sync: %s. Run: %s\n", h.Host, h.Command)
	}
}

// deleteAgent tells the operator which hosts the agent's sandbox is on and
// sends back exactly that, so the kernel can refuse if it has changed since.
func deleteAgent(c *client, args []string) {
	if len(args) == 0 || strings.HasPrefix(args[0], "-") || len(args) > 2 || (len(args) == 2 && args[1] != "--yes") {
		fail("agent delete: usage is agent delete <agent> [--yes]")
	}
	var current agentReply
	agentResponse(c, "delete", http.MethodGet, "/api/agents/"+url.PathEscape(args[0]), nil, http.StatusOK, &current)
	a := current.Agent
	hosts := make([]string, 0, len(a.Hosts))
	for _, h := range a.Hosts {
		hosts = append(hosts, h.Name)
	}
	fmt.Fprintf(os.Stderr, "Sandbox %s of agent %s is installed on hosts: %s\n", a.Sandbox.Name, printable(a.Name), valueOr(strings.Join(hosts, ", "), "none"))
	confirmation := ""
	if len(args) == 2 {
		confirmation = a.Name
	}
	confirmDeletion("agent", a.Name, confirmation)
	var reply agentReply
	agentResponse(c, "delete", http.MethodDelete, "/api/agents/"+url.PathEscape(a.Identifier), agentDelete{a.Name, hosts}, http.StatusOK, &reply)
	fmt.Printf("Deleted agent: %s\n", printable(reply.Agent.Name))
	printSyncNeeded(reply.NeedsSync)
}

func agentResponse(c *client, action, method, path string, body any, want int, into any) {
	response := mustReach(c, method, path, body, true)
	if response.StatusCode != want {
		fail("agent %s failed: %s", action, message(response))
	}
	defer response.Body.Close()
	if err := json.NewDecoder(response.Body).Decode(into); err != nil {
		fail("read agent %s response: %v", action, err)
	}
}

func listAgents(c *client, sandbox string) {
	path := "/api/agents"
	if sandbox != "" {
		path += "?sandbox=" + url.QueryEscape(sandbox)
	}
	var v struct {
		Agents []agent `json:"agents"`
	}
	agentResponse(c, "get", http.MethodGet, path, nil, http.StatusOK, &v)
	for _, a := range v.Agents {
		fmt.Printf("%s type=%s state=%s default-provider=%s sandbox=%s hosts=%s\n",
			printable(a.Name), a.Type, stateText(a.State, a.StateReason), valueOr(printable(a.DefaultProvider), "none"), a.Sandbox.Name, hostSummary(a.Hosts))
	}
}

func runAgent(c *client, args []string) {
	var v agentReply
	switch {
	case len(args) >= 1 && args[0] == "delete":
		deleteAgent(c, args[1:])
	case len(args) == 1 && args[0] == "get":
		listAgents(c, "")
	case len(args) == 2 && args[0] == "get" && args[1] == "--types":
		var types struct {
			Types []agentType `json:"agent_types"`
		}
		agentResponse(c, "types", http.MethodGet, "/api/agent-types", nil, http.StatusOK, &types)
		for _, t := range types.Types {
			note := ""
			if !t.Creatable {
				note = " (cannot be created yet)"
			}
			fmt.Printf("%s %s default-version=%s provider-types=%s%s\n", t.Type, t.Label, valueOr(t.DefaultVersion, "none"), strings.Join(t.ProviderTypes, ","), note)
		}
	case len(args) == 3 && args[0] == "get" && args[1] == "--sandbox" && args[2] != "":
		listAgents(c, args[2])
	case len(args) == 2 && args[0] == "describe":
		agentResponse(c, "describe", http.MethodGet, "/api/agents/"+url.PathEscape(args[1]), nil, http.StatusOK, &v)
		printAgent(v.Agent)
	case len(args) >= 1 && args[0] == "create":
		request, err := agentCreateArgs(args[1:])
		if err != nil {
			fail("agent create: %v", err)
		}
		agentResponse(c, "create", http.MethodPost, "/api/agents", request, http.StatusCreated, &v)
		printAgent(v.Agent)
		printSyncNeeded(v.NeedsSync)
	case len(args) >= 1 && args[0] == "edit":
		ref, request, err := agentEditArgs(args[1:])
		if err != nil {
			fail("agent edit: %v", err)
		}
		agentResponse(c, "edit", http.MethodPatch, "/api/agents/"+url.PathEscape(ref), request, http.StatusOK, &v)
		printAgent(v.Agent)
		printSyncNeeded(v.NeedsSync)
	default:
		usage(os.Stderr)
		os.Exit(2)
	}
}
