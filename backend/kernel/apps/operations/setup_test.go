package operations

import (
	"os/exec"
	"strings"
	"testing"
)

func TestSetupScriptParsesWithValuesThatNeedQuoting(t *testing.T) {
	user, key := `o'neil $(false) "q"`, `ssh-ed25519 AAAA it's @@REMOVER@@ \ ; !`
	script := setupBlock(user, key)
	check := exec.Command("bash", "-n")
	check.Stdin = strings.NewReader(script)
	if out, err := check.CombinedOutput(); err != nil {
		t.Fatalf("bash -n: %v\n%s", err, out)
	}
	// The assignments hand bash exactly the values given, unexpanded.
	start, end := strings.Index(script, "CLAWRIUM_USER="), strings.Index(script, "# Run one command as root.")
	read := exec.Command("bash", "-c", script[start:end]+`printf '%s\n%s' "$CLAWRIUM_USER" "$CLAWRIUM_KEY"`)
	out, err := read.CombinedOutput()
	if err != nil || string(out) != user+"\n"+key {
		t.Fatalf("assignments gave %q, %v", out, err)
	}
}
