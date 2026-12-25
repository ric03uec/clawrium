// The provider commands. clawctl only speaks to the kernel's HTTP interface:
// it reads a credential from a prompt, standard input or a named file, sends it
// once and never keeps or prints it.
package clawctl

import (
	"bufio"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"golang.org/x/term"
)

const (
	// Adding or replacing a credential waits for the kernel's requests to the model service.
	providerCreateTimeout = 30 * time.Second
	maxCredential         = 64 << 10
)

type providerType struct {
	Type       string `json:"type"`
	Label      string `json:"label"`
	Credential string `json:"credential"`
}
type provider struct {
	Name                string            `json:"name"`
	Type                string            `json:"type"`
	Description         string            `json:"description"`
	Labels              map[string]string `json:"labels"`
	DefaultModel        string            `json:"default_model"`
	CredentialChangedAt string            `json:"credential_changed_at"`
	NotApplied          []struct {
		DisplayName string `json:"display_name"`
		Sandbox     string `json:"sandbox"`
	} `json:"not_applied"`
	Check *struct {
		Status    string `json:"status"`
		Detail    string `json:"detail"`
		CheckedAt string `json:"checked_at"`
	} `json:"check"`
	Agents []struct {
		Name        string `json:"name"`
		Sandbox     string `json:"sandbox"`
		State       string `json:"state"`
		StateReason string `json:"state_reason"`
		Identifier  string `json:"identifier"`
		Type        string `json:"type"`
		Warning     string `json:"warning"`
		Hosts       []struct {
			Name        string `json:"name"`
			DisplayName string `json:"display_name"`
		} `json:"hosts"`
	} `json:"agents"`
}

type providerDelete struct {
	ConfirmName string   `json:"confirm_name"`
	Agents      []string `json:"agents"`
	Hosts       []string `json:"hosts"`
}

type providerEdit struct {
	Credential  *string `json:"credential,omitempty"`
	Model       *string `json:"model,omitempty"`
	Description *string `json:"description,omitempty"`
	// An empty set is sent: it removes the last label.
	Labels  map[string]string `json:"labels,omitzero"`
	removed []string
	replace bool
	file    string
}

const neverArgument = "an API key is read from a prompt or standard input, never from an argument"

// providerEditArgs takes --credential without a value: the new credential is
// given the way the first one was. Like create, it never repeats a value.
func providerEditArgs(args []string) (string, providerEdit, error) {
	var request providerEdit
	if len(args) == 0 || strings.HasPrefix(args[0], "-") {
		return "", request, errors.New("provider is required")
	}
	for i := 1; i < len(args); i++ {
		flag := args[i]
		switch flag {
		case "--credential":
			request.replace = true
			continue
		case "--model", "--description", "--label", "--remove-label", "--file":
		case "--name":
			return "", request, errors.New("a provider's name cannot be changed")
		case "--type":
			return "", request, errors.New("a provider's type cannot be changed; another way of authenticating is another provider")
		default:
			if option, _, _ := strings.Cut(flag, "="); strings.HasPrefix(option, "--") {
				return "", request, fmt.Errorf("unknown option %s; %s", option, neverArgument)
			}
			return "", request, errors.New("unexpected argument; " + neverArgument)
		}
		i++
		// An empty description clears it; every other flag needs a value.
		if i >= len(args) || (args[i] == "" && flag != "--description") {
			return "", request, fmt.Errorf("%s requires a value", flag)
		}
		value := args[i]
		switch flag {
		case "--model":
			request.Model = &value
		case "--description":
			request.Description = &value
		case "--file":
			request.file = value
		case "--label":
			key, label, ok := strings.Cut(value, "=")
			if !ok || key == "" || label == "" {
				return "", request, errors.New("--label requires KEY=VALUE")
			}
			if request.Labels == nil {
				request.Labels = map[string]string{}
			}
			request.Labels[key] = label
		case "--remove-label":
			// Removing applies to what --label has given so far, as in host edit.
			delete(request.Labels, value)
			request.removed = append(request.removed, value)
		}
	}
	if request.file != "" && !request.replace {
		return "", request, errors.New("--file is used with --credential")
	}
	if !request.replace && request.Model == nil && request.Description == nil && request.Labels == nil && request.removed == nil {
		return "", request, errors.New("provide --credential, --model, --description, --label or --remove-label")
	}
	return args[0], request, nil
}

// withoutLabels is never nil, so a set emptied by it is still sent.
func withoutLabels(labels map[string]string, keys []string) map[string]string {
	left := map[string]string{}
	maps.Copy(left, labels)
	for _, key := range keys {
		delete(left, key)
	}
	return left
}

// readCredential reads a credential the way its type is given.
func readCredential(kind providerType, file string) (string, error) {
	switch kind.Credential {
	case "file":
		if file == "" {
			return "", fmt.Errorf("--file PATH is required for %s", kind.Type)
		}
		content, path, err := readSignInFile(file)
		if err != nil {
			return "", err
		}
		fmt.Fprintf(os.Stderr, "Sending sign-in file: %s (%d bytes)\n", path, len(content))
		return content, nil
	case "api-key":
		if file != "" {
			return "", fmt.Errorf("--file is not used for %s; give the key at the prompt or on standard input", kind.Type)
		}
		return readAPIKey()
	}
	return "", fmt.Errorf("this clawctl cannot give a %q credential; upgrade clawctl", kind.Credential)
}

type providerCreate struct {
	Name        string            `json:"name"`
	Type        string            `json:"type"`
	Credential  string            `json:"credential,omitempty"`
	Model       string            `json:"model,omitempty"`
	Description string            `json:"description,omitempty"`
	Labels      map[string]string `json:"labels,omitempty"`
	file        string
}

// providerCreateArgs never repeats a value it does not understand: it could be
// a key that someone tried to pass as an argument.
func providerCreateArgs(args []string) (providerCreate, error) {
	request := providerCreate{Labels: map[string]string{}}
	if len(args) == 0 || strings.HasPrefix(args[0], "-") {
		return request, errors.New("name is required")
	}
	request.Name = args[0]
	for i := 1; i < len(args); i++ {
		flag := args[i]
		switch flag {
		case "--type", "--model", "--description", "--label", "--file":
		default:
			if option, _, _ := strings.Cut(flag, "="); strings.HasPrefix(option, "--") {
				return request, fmt.Errorf("unknown option %s; an API key is read from a prompt or standard input, never from an argument", option)
			}
			return request, errors.New("unexpected argument; an API key is read from a prompt or standard input, never from an argument")
		}
		i++
		if i >= len(args) || args[i] == "" {
			return request, fmt.Errorf("%s requires a value", flag)
		}
		switch flag {
		case "--type":
			request.Type = args[i]
		case "--model":
			request.Model = args[i]
		case "--description":
			request.Description = args[i]
		case "--file":
			request.file = args[i]
		case "--label":
			key, value, ok := strings.Cut(args[i], "=")
			if !ok || key == "" || value == "" {
				return request, errors.New("--label requires KEY=VALUE")
			}
			request.Labels[key] = value
		}
	}
	if request.Type == "" {
		return request, errors.New("--type is required")
	}
	return request, nil
}

// readSignInFile returns the file's bytes unchanged and the path that was read.
func readSignInFile(path string) (string, string, error) {
	absolute, err := filepath.Abs(path)
	if err != nil {
		return "", "", err
	}
	file, err := os.Open(absolute)
	if err != nil {
		return "", "", fmt.Errorf("read sign-in file: %w", err)
	}
	defer file.Close()
	data, err := io.ReadAll(io.LimitReader(file, maxCredential+1))
	if err != nil {
		return "", "", fmt.Errorf("read sign-in file: %w", err)
	}
	switch {
	case len(data) == 0:
		return "", "", fmt.Errorf("sign-in file %s is empty", absolute)
	case len(data) > maxCredential:
		return "", "", fmt.Errorf("sign-in file %s is larger than %d bytes", absolute, maxCredential)
	case !utf8.Valid(data):
		// Sending it would silently change its bytes.
		return "", "", fmt.Errorf("sign-in file %s is not a text file", absolute)
	}
	return string(data), absolute, nil
}

func readAPIKey() (string, error) {
	var data []byte
	var err error
	if term.IsTerminal(int(os.Stdin.Fd())) {
		data, err = promptHidden("API key: ")
	} else {
		data, err = io.ReadAll(io.LimitReader(os.Stdin, maxCredential+1))
	}
	if err != nil {
		return "", fmt.Errorf("read API key: %w", err)
	}
	key := strings.TrimSpace(string(data))
	if key == "" {
		return "", errors.New("no API key was given at the prompt or on standard input")
	}
	return key, nil
}

// promptHidden turns echo off before the prompt appears, so a key that arrives
// as soon as it is asked for is not shown.
func promptHidden(label string) ([]byte, error) {
	fd := int(os.Stdin.Fd())
	state, err := term.MakeRaw(fd)
	if err != nil {
		return nil, err
	}
	prompt := term.NewTerminal(struct {
		io.Reader
		io.Writer
	}{os.Stdin, os.Stderr}, "")
	line, err := prompt.ReadPassword(label)
	if restored := term.Restore(fd, state); err == nil {
		err = restored
	}
	return []byte(line), err
}

// checkWords names a test result as the other clients do.
var checkWords = map[string]string{"valid": "valid", "refused": "refused", "could_not_test": "could not test"}

func checkLine(p provider) string {
	if p.Check == nil {
		return "Connection: not tested"
	}
	return fmt.Sprintf("Connection: %s\nLast checked: %s\n%s", valueOr(checkWords[p.Check.Status], p.Check.Status), p.Check.CheckedAt, printable(p.Check.Detail))
}

func printProvider(p provider) {
	fmt.Printf("Name: %s\nType: %s\nDescription: %s\nDefault model: %s\nCredential changed: %s\n", printable(p.Name), p.Type, valueOr(p.Description, "none"), printable(p.DefaultModel), p.CredentialChangedAt)
	labels := make([]string, 0, len(p.Labels))
	for k, v := range p.Labels {
		labels = append(labels, k+"="+v)
	}
	sort.Strings(labels)
	if len(labels) > 0 {
		fmt.Printf("Labels: %s\n", printable(strings.Join(labels, ", ")))
	}
	fmt.Println(checkLine(p))
	for _, h := range p.NotApplied {
		fmt.Printf("New credential not applied yet: %s (sandbox %s)\n", h.DisplayName, h.Sandbox)
	}
	if len(p.Agents) == 0 {
		fmt.Println("Agents: none use this provider")
	}
	for _, a := range p.Agents {
		fmt.Printf("Agent: %s (sandbox %s, %s) type %s\n", printable(a.Name), a.Sandbox, stateText(a.State, a.StateReason), a.Type)
		if a.Warning != "" {
			fmt.Printf("Warning for %s: %s\n", printable(a.Name), a.Warning)
		}
	}
}

// pickModel is the second step of adding: it shows the models the service lists
// for the credential, as they came, and returns the one the operator picks. The
// credential stays in this process between the two.
func pickModel(c *client, name, kind, credential string) string {
	var v struct {
		Check struct {
			Status string `json:"status"`
			Detail string `json:"detail"`
		} `json:"check"`
		Models []string `json:"models"`
	}
	providerResponse(c, "create", http.MethodPost, "/api/provider-tests", map[string]string{"name": name, "type": kind, "credential": credential}, http.StatusOK, &v)
	if v.Check.Status != "valid" {
		fail("provider create failed: %s", printable(v.Check.Detail))
	}
	for i, model := range v.Models {
		fmt.Printf("%3d  %s\n", i+1, printable(model))
	}
	// Standard input that is not a terminal has already been used for the key.
	if !term.IsTerminal(int(os.Stdin.Fd())) {
		fail("provider create: nothing was added; a default model is required, so give one of these with --model NAME")
	}
	fmt.Fprint(os.Stderr, "Default model (name or number): ")
	line, err := bufio.NewReader(os.Stdin).ReadString('\n')
	if err != nil && line == "" {
		fail("provider create: nothing was added; read default model: %v", err)
	}
	model, err := chosenModel(v.Models, strings.TrimSpace(line))
	if err != nil {
		fail("provider create: %v", err)
	}
	return model
}

func chosenModel(models []string, given string) (string, error) {
	if slices.Contains(models, given) {
		return given, nil
	}
	if number, err := strconv.Atoi(given); err == nil && number >= 1 && number <= len(models) {
		return models[number-1], nil
	}
	return "", errors.New("nothing was added; a default model is required: a listed name or its number")
}

func providerResponse(c *client, action, method, path string, body any, want int, into any) {
	deadline := timeout
	if method == http.MethodPost || method == http.MethodPatch {
		deadline = providerCreateTimeout
	}
	response := mustReachWithin(c, method, path, body, true, deadline)
	if response.StatusCode != want {
		fail("provider %s failed: %s", action, message(response))
	}
	defer response.Body.Close()
	if err := json.NewDecoder(response.Body).Decode(into); err != nil {
		fail("read provider %s response: %v", action, err)
	}
}

func providerTypes(c *client) []providerType {
	var v struct {
		Types []providerType `json:"provider_types"`
	}
	providerResponse(c, "types", http.MethodGet, "/api/provider-types", nil, http.StatusOK, &v)
	return v.Types
}

func editProvider(c *client, args []string) {
	name, request, err := providerEditArgs(args)
	if err != nil {
		fail("provider edit: %v", err)
	}
	address := "/api/providers/" + url.PathEscape(name)
	// Each read gets its own value: decoding into a used one would keep the
	// labels that the next reply no longer has.
	read := func() provider {
		var current struct {
			Provider provider `json:"provider"`
		}
		providerResponse(c, "edit", http.MethodGet, address, nil, http.StatusOK, &current)
		return current.Provider
	}
	if request.replace {
		kind := read().Type
		types := providerTypes(c)
		index := slices.IndexFunc(types, func(t providerType) bool { return t.Type == kind })
		if index < 0 {
			fail("provider edit: the server does not list the type %s", kind)
		}
		credential, err := readCredential(types[index], request.file)
		if err != nil {
			fail("provider edit: %v", err)
		}
		request.Credential = &credential
	}
	// --label replaces the whole set; --remove-label alone takes from the one
	// the provider has now.
	if request.Labels == nil && request.removed != nil {
		request.Labels = withoutLabels(read().Labels, request.removed)
	}
	var v struct {
		Provider  provider     `json:"provider"`
		NeedsSync []syncNeeded `json:"needs_sync"`
	}
	providerResponse(c, "edit", http.MethodPatch, address, request, http.StatusOK, &v)
	printProvider(v.Provider)
	printSyncNeeded(v.NeedsSync)
}

// removalNotice tells what a removal reaches, and returns exactly that to send
// back, so the kernel can refuse if it has changed since.
func removalNotice(p provider) (string, providerDelete) {
	request := providerDelete{ConfirmName: p.Name, Agents: []string{}, Hosts: []string{}}
	var out strings.Builder
	if len(p.Agents) == 0 {
		fmt.Fprintf(&out, "No agent uses provider %s. Its credential is destroyed with it.\n", printable(p.Name))
		return out.String(), request
	}
	fmt.Fprintf(&out, "Provider %s is used by these agents, which become Failed:\n", printable(p.Name))
	var shown []string
	for _, a := range p.Agents {
		fmt.Fprintf(&out, "  %s (sandbox %s)\n", printable(a.Name), a.Sandbox)
		request.Agents = append(request.Agents, a.Identifier)
		for _, h := range a.Hosts {
			if !slices.Contains(request.Hosts, h.Name) {
				request.Hosts = append(request.Hosts, h.Name)
				shown = append(shown, valueOr(h.DisplayName, h.Name))
			}
		}
	}
	if len(shown) == 0 {
		out.WriteString("Their sandboxes are installed on 0 hosts.\n")
		return out.String(), request
	}
	sort.Strings(shown)
	fmt.Fprintf(&out, "Their sandboxes are installed on %d %s: %s\n", len(shown), plural(len(shown), "host"), strings.Join(shown, ", "))
	out.WriteString("Nothing changes on a machine now. The credential stays on each host until the sandbox is synced there or uninstalled.\n")
	return out.String(), request
}

func plural(count int, noun string) string {
	if count == 1 {
		return noun
	}
	return noun + "s"
}

func deleteProvider(c *client, args []string) {
	if len(args) == 0 || strings.HasPrefix(args[0], "-") || len(args) > 2 || (len(args) == 2 && args[1] != "--yes") {
		fail("provider delete: usage is provider delete <provider> [--yes]")
	}
	address := "/api/providers/" + url.PathEscape(args[0])
	var current struct {
		Provider provider `json:"provider"`
	}
	providerResponse(c, "delete", http.MethodGet, address, nil, http.StatusOK, &current)
	notice, request := removalNotice(current.Provider)
	fmt.Fprint(os.Stderr, notice)
	confirmation := ""
	if len(args) == 2 {
		confirmation = current.Provider.Name
	}
	confirmDeletion("provider", current.Provider.Name, confirmation)
	var reply struct {
		Provider  provider     `json:"provider"`
		NeedsSync []syncNeeded `json:"needs_sync"`
	}
	providerResponse(c, "delete", http.MethodDelete, address, request, http.StatusOK, &reply)
	fmt.Printf("Deleted provider: %s\n", printable(reply.Provider.Name))
	for _, a := range reply.Provider.Agents {
		fmt.Printf("Agent: %s (sandbox %s, %s)\n", printable(a.Name), a.Sandbox, stateText(a.State, a.StateReason))
	}
	printSyncNeeded(reply.NeedsSync)
}

func runProvider(c *client, args []string) {
	switch {
	case len(args) == 1 && args[0] == "get":
		var v struct {
			Providers []provider `json:"providers"`
		}
		providerResponse(c, "get", http.MethodGet, "/api/providers", nil, http.StatusOK, &v)
		for _, p := range v.Providers {
			status, checked := "not tested", "never"
			if p.Check != nil {
				status, checked = valueOr(checkWords[p.Check.Status], p.Check.Status), p.Check.CheckedAt
			}
			fmt.Printf("%s %s default-model=%s credential-changed=%s status=%q last-checked=%s\n", printable(p.Name), p.Type, printable(p.DefaultModel), p.CredentialChangedAt, status, checked)
		}
	case len(args) == 2 && args[0] == "get" && args[1] == "--types":
		for _, kind := range providerTypes(c) {
			fmt.Printf("%s %s\n", kind.Type, kind.Label)
		}
	case len(args) == 2 && args[0] == "describe":
		var v struct {
			Provider provider `json:"provider"`
		}
		providerResponse(c, "describe", http.MethodGet, "/api/providers/"+url.PathEscape(args[1]), nil, http.StatusOK, &v)
		printProvider(v.Provider)
	case len(args) == 2 && args[0] == "check":
		var v struct {
			Provider provider `json:"provider"`
		}
		providerResponse(c, "check", http.MethodPost, "/api/providers/"+url.PathEscape(args[1])+"/check", nil, http.StatusOK, &v)
		fmt.Println(checkLine(v.Provider))
		// A test that did not pass fails the command, so a script can rely on it.
		if v.Provider.Check == nil || v.Provider.Check.Status != "valid" {
			os.Exit(1)
		}
	case len(args) >= 1 && args[0] == "create":
		request, err := providerCreateArgs(args[1:])
		if err != nil {
			fail("provider create: %v", err)
		}
		// The kernel says how each type is given. An unknown type is sent
		// without a credential so the kernel's refusal names the supported ones.
		for _, kind := range providerTypes(c) {
			if kind.Type != request.Type {
				continue
			}
			if request.Credential, err = readCredential(kind, request.file); err != nil {
				fail("provider create: %v", err)
			}
			if request.Model == "" {
				request.Model = pickModel(c, request.Name, request.Type, request.Credential)
			}
		}
		var v struct {
			Provider provider `json:"provider"`
		}
		providerResponse(c, "create", http.MethodPost, "/api/providers", request, http.StatusCreated, &v)
		printProvider(v.Provider)
	case len(args) >= 1 && args[0] == "edit":
		editProvider(c, args[1:])
	case len(args) >= 1 && args[0] == "delete":
		deleteProvider(c, args[1:])
	default:
		usage(os.Stderr)
		os.Exit(2)
	}
}
