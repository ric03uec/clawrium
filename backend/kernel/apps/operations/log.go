// The history of an operation: one entry per line. A line that stands for a
// real step also records how that step ended, so clients never guess a result
// from the text. Nothing a remote program printed becomes a step: names and
// failure reasons come from the fixed tables in this file.
package operations

import (
	"bufio"
	"context"
	"errors"
	"github.com/ric03uec/clawrium/backend/kernel/system/printable"
	"io"
	"os"
	"os/exec"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"
)

const (
	StepRunning   = "running"
	StepSucceeded = "succeeded"
	StepFailed    = "failed"
	StepWarning   = "warning"
)

type LogEntry struct {
	Text   string    `json:"text"`
	Result string    `json:"result,omitempty"`
	Detail string    `json:"detail,omitempty"`
	At     time.Time `json:"at"`
}

type Log []LogEntry

func NewEntry(text, result, detail string) LogEntry {
	return LogEntry{Text: text, Result: result, Detail: detail, At: time.Now().UTC().Truncate(time.Microsecond)}
}

// Settle ends every running step with result.
func (l Log) Settle(result, detail string) {
	for i := range l {
		if l[i].Result == StepRunning {
			l[i].Result, l[i].Detail = result, detail
		}
	}
}

func (l Log) running() bool {
	return slices.ContainsFunc(l, func(e LogEntry) bool { return e.Result == StepRunning })
}

var closingLine = regexp.MustCompile(`^(workflow|host|sandbox) \S+ (started|succeeded|failed|interrupted|finished with a warning)$|^workflow interrupted by kernel restart$`)

// Shown is the log as a client reads it. A failed operation with no failed
// step, as in history stored before steps had results, marks the last line
// before the failure and nothing else.
func (l Log) Shown(status, reason string) Log {
	out := slices.Clone(l)
	if out == nil {
		out = Log{}
	}
	if status != "failed" && status != "interrupted" {
		return out
	}
	out.Settle(StepFailed, reason)
	if slices.ContainsFunc(out, func(e LogEntry) bool { return e.Result == StepFailed }) {
		return out
	}
	for i := len(out) - 1; i >= 0; i-- {
		if !closingLine.MatchString(out[i].Text) {
			out[i].Result, out[i].Detail = StepFailed, reason
			break
		}
	}
	return out
}

// A runner reports progress as plain lines. These prefixes turn a line into the
// start of a step, or end the running step badly.
const (
	stepPrefix    = "step: "
	failedPrefix  = "failed: "
	warningPrefix = "warned: "
)

const (
	stepIdentity        = "Verify the machine identity"
	stepDetails         = "Read host details"
	reasonUnreachable   = "the host could not be reached over SSH"
	reasonNoPlaybook    = "the playbook could not run"
	reasonIdentity      = "the machine identity changed or could not be read"
	reasonNotEnrolled   = "host connection is not enrolled"
	reasonNoObservation = "the host returned no readable details"
	reasonDetails       = "host details could not be read; use Check status"
)

// Keyed by the task names of the shipped playbooks.
var playbookSteps = map[string]struct{ label, reason string }{
	"Gathering Facts": {"Gather machine facts", "the machine facts could not be read"},
	"verify the enrolled Ubuntu x86_64 platform remotely":      {"Verify the Ubuntu x86_64 platform", "the host is not running Ubuntu on x86_64"},
	"observe remote kernel identity":                           {"Read the kernel identity", "the kernel identity could not be read"},
	"create Clawrium-owned configuration directory":            {"Create the Clawrium configuration directory", "the configuration directory could not be created"},
	"write idempotent Clawrium host state":                     {"Write the Clawrium host state", "the host state could not be written"},
	"observe managed Clawrium state without changing it":       {"Look for the Clawrium host state", "the host state could not be read"},
	"collect integer CPU memory and root filesystem values":    {"Read CPU, memory and disk", "CPU, memory and disk could not be read"},
	"write the typed status result to the controller":          {"Return the host details", "the details could not be returned"},
	"assert supported platform":                                {"Check the platform", "the host is not running Ubuntu on x86_64"},
	"provision sandbox through the enrolled controller helper": {"Create the sandbox user on the host", "the sandbox user could not be provisioned"},
}

var fixedProgress = func() map[string]bool {
	out := map[string]bool{}
	for _, value := range []string{stepIdentity, stepDetails, reasonUnreachable, reasonNoPlaybook, reasonIdentity, reasonNotEnrolled, reasonNoObservation, reasonDetails} {
		out[value] = true
	}
	for _, step := range playbookSteps {
		out[step.label], out[step.reason] = true, true
	}
	return out
}()

// ReadProgress applies one reported line to a log of steps.
func ReadProgress(line string, step func(string), end func(result, detail string), info func(string)) {
	switch {
	case strings.HasPrefix(line, stepPrefix) && fixedProgress[line[len(stepPrefix):]]:
		step(line[len(stepPrefix):])
	case strings.HasPrefix(line, failedPrefix) && fixedProgress[line[len(failedPrefix):]]:
		end(StepFailed, line[len(failedPrefix):])
	case strings.HasPrefix(line, warningPrefix) && fixedProgress[line[len(warningPrefix):]]:
		end(StepWarning, line[len(warningPrefix):])
	default:
		info(line)
	}
}

type progressKey struct{}

// WithProgress lets a status check report its steps.
func WithProgress(ctx context.Context, report func(string)) context.Context {
	return context.WithValue(ctx, progressKey{}, report)
}

func progressFrom(ctx context.Context) func(string) {
	if report, ok := ctx.Value(progressKey{}).(func(string)); ok {
		return report
	}
	return func(string) {}
}

// RunPlaybook runs a shipped playbook and reports each task it starts. Ansible's
// output can hold inventory and authentication context, so only known task
// names and a fixed reason leave this function.
func RunPlaybook(cmd *exec.Cmd, report func(string)) error {
	if cmd.Env == nil {
		cmd.Env = os.Environ()
	}
	cmd.Env = append(cmd.Env, "PYTHONUNBUFFERED=1", "ANSIBLE_NOCOLOR=1", "ANSIBLE_STDOUT_CALLBACK=default")
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	stderr, err := cmd.StderrPipe()
	if err != nil {
		return err
	}
	if err := cmd.Start(); err != nil {
		report(reasonNoPlaybook)
		return errors.New(reasonNoPlaybook)
	}
	var wg sync.WaitGroup
	wg.Add(1)
	go func() { defer wg.Done(); _, _ = io.Copy(io.Discard, stderr) }()
	reason, unreachable := reasonNoPlaybook, false
	lines := bufio.NewScanner(stdout)
	lines.Buffer(make([]byte, 64<<10), 1<<20)
	for lines.Scan() {
		line := lines.Text()
		if rest, ok := strings.CutPrefix(line, "TASK ["); ok {
			name, _, _ := strings.Cut(rest, "]")
			if step, known := playbookSteps[name]; known {
				reason = step.reason
				report(stepPrefix + step.label)
			}
		}
		unreachable = unreachable || strings.Contains(line, "UNREACHABLE!")
	}
	_, _ = io.Copy(io.Discard, stdout)
	wg.Wait()
	if err := cmd.Wait(); err != nil {
		if unreachable {
			reason = reasonUnreachable
		}
		report(failedPrefix + reason)
		return errors.New(reason)
	}
	return nil
}

// AgentWarning picks one agent's part out of the warning a sandbox run kept.
func AgentWarning(warning, name string) string {
	// A run writes names with their format characters as escapes.
	name = printable.Text(name)
	for i, part := range strings.Split(warning, "; agent ") {
		if i > 0 {
			part = "agent " + part
		}
		if reason, ok := strings.CutPrefix(part, "agent "+name+": "); ok {
			return reason
		}
	}
	return ""
}
