package clawctl

import (
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func TestProviderCreateArguments(t *testing.T) {
	request, err := providerCreateArgs([]string{"team", "--type", "codex-chatgpt", "--model", "m", "--description", "d", "--label", "a=b", "--file", "auth.json"})
	if err != nil || request.Name != "team" || request.Type != "codex-chatgpt" || request.Model != "m" || request.Description != "d" || request.Labels["a"] != "b" || request.file != "auth.json" || request.Credential != "" {
		t.Fatalf("arguments = %+v %v", request, err)
	}
	// A key given as an argument is refused without being repeated.
	for _, args := range [][]string{
		{"team", "--type", "codex-api-key", "--key", "sk-fixture-argument"},
		{"team", "--type", "codex-api-key", "--key=sk-fixture-argument"},
		{"team", "--type", "codex-api-key", "sk-fixture-argument"},
		{"team", "--type", "codex-api-key", "-ksk-fixture-argument"},
	} {
		_, err := providerCreateArgs(args)
		if err == nil || strings.Contains(err.Error(), "sk-fixture") {
			t.Errorf("%v: %v", args[3:], err)
		}
	}
	for _, args := range [][]string{{}, {"--type", "codex-api-key"}, {"team"}, {"team", "--type"}, {"team", "--type", "t", "--label", "a"}} {
		if _, err := providerCreateArgs(args); err == nil {
			t.Errorf("accepted %v", args)
		}
	}
}

func TestReadSignInFile(t *testing.T) {
	directory := t.TempDir()
	path := filepath.Join(directory, "auth.json")
	write := func(content []byte) {
		if err := os.WriteFile(path, content, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	write([]byte("{\"a\": 1}\n"))
	content, absolute, err := readSignInFile(path)
	if err != nil || content != "{\"a\": 1}\n" || absolute != path {
		t.Fatalf("read = %q %q %v", content, absolute, err)
	}
	for _, bad := range [][]byte{{}, {0xff, 0xfe}, make([]byte, maxCredential+1)} {
		write(bad)
		if _, _, err := readSignInFile(path); err == nil {
			t.Errorf("accepted a file of %d bytes", len(bad))
		}
	}
	if _, _, err := readSignInFile(filepath.Join(directory, "missing")); err == nil {
		t.Error("accepted a missing file")
	}
}

func TestProviderEditArguments(t *testing.T) {
	name, request, err := providerEditArgs([]string{"p", "--credential", "--file", "auth.json", "--model", "m", "--description", "", "--label", "a=b"})
	if err != nil || name != "p" || !request.replace || request.file != "auth.json" || *request.Model != "m" || *request.Description != "" || request.Labels["a"] != "b" {
		t.Fatalf("parsed %q %+v %v", name, request, err)
	}
	for reason, args := range map[string][]string{
		"provider is required":             {},
		"provide --credential":             {"p"},
		"--file is used with --credential": {"p", "--file", "auth.json"},
		"--model requires a value":         {"p", "--model"},
		"--label requires KEY=VALUE":       {"p", "--label", "a"},
		"name cannot be changed":           {"p", "--name", "q"},
		"type cannot be changed":           {"p", "--type", "codex-api-key"},
		"unexpected argument":              {"p", "--credential", "sk-fixture-argument"},
		"unknown option --key; an API key": {"p", "--key=sk-fixture-argument"},
		"never from an argument":           {"p", "--credential=sk-fixture-argument"},
	} {
		_, _, err := providerEditArgs(args)
		if err == nil || !strings.Contains(err.Error(), reason) || strings.Contains(err.Error(), "sk-fixture") {
			t.Errorf("%v: %v, want %q", args, err, reason)
		}
	}
}

func TestProviderRemovalNotice(t *testing.T) {
	var p provider
	if err := json.Unmarshal([]byte(`{"name":"p","agents":[
	 {"identifier":"a","name":"A","sandbox":"one","hosts":[{"name":"h2","display_name":"two"},{"name":"h1","display_name":"one"}]},
	 {"identifier":"b","name":"B","sandbox":"two","hosts":[{"name":"h1","display_name":"one"}]}]}`), &p); err != nil {
		t.Fatal(err)
	}
	notice, request := removalNotice(p)
	for _, line := range []string{"A (sandbox one)", "B (sandbox two)", "installed on 2 hosts: one, two", "stays on each host until the sandbox is synced there or uninstalled"} {
		if !strings.Contains(notice, line) {
			t.Errorf("notice lacks %q: %s", line, notice)
		}
	}
	if request.ConfirmName != "p" || !slices.Equal(request.Agents, []string{"a", "b"}) || !slices.Equal(request.Hosts, []string{"h2", "h1"}) {
		t.Errorf("confirmation = %+v", request)
	}
	notice, request = removalNotice(provider{Name: "spare"})
	if !strings.Contains(notice, "No agent uses provider spare") || request.Agents == nil || request.Hosts == nil {
		t.Errorf("unused = %q %+v", notice, request)
	}
}

func TestChosenModel(t *testing.T) {
	models := []string{"gpt-first", "vendor/model:free", "3"}
	for given, want := range map[string]string{"gpt-first": "gpt-first", "2": "vendor/model:free", "3": "3", "1": "gpt-first"} {
		if got, err := chosenModel(models, given); err != nil || got != want {
			t.Errorf("chosenModel(%q) = %q %v", given, got, err)
		}
	}
	for _, given := range []string{"", "0", "4", "gpt-unlisted"} {
		if _, err := chosenModel(models, given); err == nil {
			t.Errorf("accepted %q", given)
		}
	}
}

func TestFormatCharactersArePrintedAsEscapes(t *testing.T) {
	if got := printable("team\u202etxt\u2066"); got != `team\u202etxt\u2066` {
		t.Fatalf("printable = %q", got)
	}
	notice, request := removalNotice(provider{Name: "spare\u202e"})
	if !strings.Contains(notice, `spare\u202e`) || strings.ContainsRune(notice, '\u202e') || request.ConfirmName != "spare\u202e" {
		t.Errorf("notice = %q %+v", notice, request)
	}
}

// An emptied label set is sent as {}, which is what removes the last label.
func TestProviderEditRemovesLabels(t *testing.T) {
	_, request, err := providerEditArgs([]string{"p", "--remove-label", "zone"})
	if err != nil || request.Labels != nil || !slices.Equal(request.removed, []string{"zone"}) {
		t.Fatalf("parsed %+v %v", request, err)
	}
	for _, test := range []struct {
		labels map[string]string
		keys   []string
		want   string
	}{
		{map[string]string{"zone": "lab"}, []string{"zone"}, `{"labels":{}}`},
		{map[string]string{"zone": "lab", "team": "a"}, []string{"zone"}, `{"labels":{"team":"a"}}`},
		{map[string]string{"team": "a"}, []string{"absent"}, `{"labels":{"team":"a"}}`},
		{nil, []string{"absent"}, `{"labels":{}}`},
	} {
		sent, err := json.Marshal(providerEdit{Labels: withoutLabels(test.labels, test.keys)})
		if err != nil || string(sent) != test.want {
			t.Errorf("without %v from %v = %s %v, want %s", test.keys, test.labels, sent, err, test.want)
		}
	}
	// --label replaces the set, and flags apply in the order given, as in host edit.
	for _, test := range []struct {
		args []string
		want string
	}{
		{[]string{"p", "--label", "a=1", "--remove-label", "a"}, `{"labels":{}}`},
		{[]string{"p", "--remove-label", "a", "--label", "a=1"}, `{"labels":{"a":"1"}}`},
		{[]string{"p", "--description", "d"}, `{"description":"d"}`},
	} {
		_, request, err := providerEditArgs(test.args)
		sent, _ := json.Marshal(request)
		if err != nil || string(sent) != test.want {
			t.Errorf("%v = %s %v, want %s", test.args, sent, err, test.want)
		}
	}
	if _, _, err := providerEditArgs([]string{"p", "--remove-label"}); err == nil || err.Error() != "--remove-label requires a value" {
		t.Errorf("missing key: %v", err)
	}
}
