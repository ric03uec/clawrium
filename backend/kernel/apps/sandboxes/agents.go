package sandboxes

// The agent steps of a sandbox install or sync. What a run applies is read
// once, when it is admitted, so a change made while it runs cannot leave a host
// half-applied: the run finishes with what it started with, and the pair is
// then Configured. Every step runs as the sandbox user over the sandbox's own
// SSH connection; credentials travel only on that connection's stdin.

import (
	"bufio"
	"context"
	"crypto/sha256"
	_ "embed"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/ric03uec/clawrium/backend/kernel/apps/operations"
	"github.com/ric03uec/clawrium/backend/kernel/system/printable"
	"github.com/ric03uec/clawrium/backend/kernel/system/redact"
	"golang.org/x/crypto/ssh"
)

//go:embed playbooks/agent-step.py
var agentStepScript string

const (
	signInType = "codex-chatgpt"
	apiKeyType = "codex-api-key"
)

// agentRuntime is what differs by agent type on this side of a run; the host
// program holds the rest under the same name.
type agentRuntime struct {
	// program names the agent's program in the operation log.
	program string
	// auth is the credential file the program reads for a provider.
	auth func(kind string, credential []byte) ([]byte, error)
	// services is the program's own name for each provider type's service,
	// for a program that has to be told which one to use.
	services map[string]string
}

var piServices = map[string]string{apiKeyType: "openai", "openrouter-api-key": "openrouter", "claude-api-key": "anthropic"}

var agentRuntimes = map[string]agentRuntime{
	"codex": {program: "codex", auth: codexAuth},
	"pi":    {program: "pi", auth: piAuth, services: piServices},
	// The type's name is claude-code; the program it installs is claude.
	"claude-code": {program: "claude", auth: claudeAuth},
}

// plannedProvider is a provider an agent has that still exists.
type plannedProvider struct {
	Name, Type, Model string
	Sealed            []byte
}

type plannedAgent struct {
	// Name is as it is printed, with format characters as escapes.
	ID, Name, Type, Version string
	// Providers are in the order they were added; the one at Default is in use.
	Providers []plannedProvider
	Default   int
}

type plan []plannedAgent

type agentRow struct {
	ID, Name, AgentType, Version, Default string
	Provider                              *string
	Removed                               *bool
	Type, Model                           *string
	Sealed                                []byte
}

// readPlan is one statement, so it sees the sandbox's agents, providers and
// credentials as they were at a single moment.
func readPlan(ctx context.Context, tx pgx.Tx, sandbox string) (plan, error) {
	rows, err := tx.Query(ctx, `SELECT a.identifier,a.name,a.type,a.version,coalesce(a.default_provider,''),x.provider_name,x.removed_type IS NOT NULL,p.type,p.default_model,c.ciphertext
	 FROM agents a
	 LEFT JOIN agent_providers x ON x.agent_identifier=a.identifier
	 LEFT JOIN providers p ON p.name=x.provider_name AND x.removed_type IS NULL
	 LEFT JOIN provider_credentials c ON c.provider_name=p.name
	 WHERE a.sandbox_identifier=$1 ORDER BY a.identifier,x.position`, sandbox)
	if err != nil {
		return nil, err
	}
	found, err := pgx.CollectRows(rows, pgx.RowToStructByPos[agentRow])
	if err != nil {
		return nil, err
	}
	return planOf(found), nil
}

// planOf leaves out removed providers. When the default was removed, the one
// that follows it is used, wrapping to the first.
func planOf(rows []agentRow) plan {
	var out plan
	passed := false
	for _, row := range rows {
		if len(out) == 0 || out[len(out)-1].ID != row.ID {
			out = append(out, plannedAgent{ID: row.ID, Name: printable.Text(row.Name), Type: row.AgentType, Version: row.Version})
			passed = false
		}
		agent := &out[len(out)-1]
		if row.Provider == nil {
			continue
		}
		isDefault := *row.Provider == row.Default
		if row.Removed != nil && *row.Removed || row.Type == nil {
			passed = passed || isDefault
			continue
		}
		if isDefault || passed {
			agent.Default, passed = len(agent.Providers), false
		}
		agent.Providers = append(agent.Providers, plannedProvider{*row.Provider, *row.Type, *row.Model, row.Sealed})
	}
	return out
}

// fingerprint names what a run puts on a host. A replaced credential changes it
// because it is sealed anew; a rename or description does not.
func (p plan) fingerprint() string {
	sum := sha256.New()
	put := func(value string) { fmt.Fprintf(sum, "%d:%s", len(value), value) }
	for _, agent := range p {
		put(agent.ID)
		put(agent.Type)
		put(agent.Version)
		for i, provider := range agent.Providers {
			put(provider.Name)
			put(string(provider.Sealed))
			if i == agent.Default {
				put(provider.Model)
			}
		}
		put("end")
	}
	return hex.EncodeToString(sum.Sum(nil))
}

func (p plan) warning() string {
	var without []string
	for _, agent := range p {
		if len(agent.Providers) == 0 {
			without = append(without, "agent "+agent.Name+" has no provider and cannot reach a model")
		}
	}
	return strings.Join(without, "; ")
}

// currentPlan reads the plan again when a run ends. It first waits for any
// provider change that is committing, so that change is not missed.
func currentPlan(ctx context.Context, tx pgx.Tx, sandbox string) (plan, error) {
	if _, err := tx.Exec(ctx, `SELECT 1 FROM providers WHERE name IN (SELECT x.provider_name FROM agent_providers x
	 JOIN agents a ON a.identifier=x.agent_identifier WHERE a.sandbox_identifier=$1 AND x.removed_type IS NULL) FOR SHARE`, sandbox); err != nil {
		return nil, err
	}
	return readPlan(ctx, tx, sandbox)
}

type stepAgent struct {
	ID      string `json:"id"`
	Type    string `json:"type"`
	Version string `json:"version"`
}

type stepPayload struct {
	Agent *stepAgent `json:"agent"`
	// Kept is every agent the sandbox still holds; the rest are removed.
	Kept     []stepAgent       `json:"kept"`
	Provider string            `json:"provider,omitempty"`
	Model    string            `json:"model,omitempty"`
	Auth     []byte            `json:"auth"`
	Held     map[string][]byte `json:"held"`
}

// codexAuth is the file Codex reads a credential from. A sign-in file is stored
// as Codex wrote it and is placed byte for byte.
func codexAuth(kind string, credential []byte) ([]byte, error) {
	if kind != apiKeyType {
		return credential, nil
	}
	return json.Marshal(map[string]string{"auth_mode": "apikey", "OPENAI_API_KEY": string(credential)})
}

// piAuth is Pi's auth.json for one provider. Pi reads "$NAME" in a key as an
// environment variable and a leading "!" as a command, so both are escaped.
func piAuth(kind string, credential []byte) ([]byte, error) {
	service, ok := piServices[kind]
	if !ok {
		return nil, fmt.Errorf("a Pi agent cannot use a provider of type %s", kind)
	}
	key := strings.ReplaceAll(string(credential), "$", "$$")
	if strings.HasPrefix(key, "!") {
		key = "$" + key
	}
	return json.Marshal(map[string]map[string]string{service: {"type": "api_key", "key": key}})
}

// claudeAuth is the file Claude Code's apiKeyHelper prints: the key alone.
func claudeAuth(kind string, credential []byte) ([]byte, error) {
	if kind != "claude-api-key" {
		return nil, fmt.Errorf("a Claude Code agent cannot use a provider of type %s", kind)
	}
	return credential, nil
}

// secrets are the values of a credential that no message may repeat.
func secrets(kind string, credential []byte) []string {
	if kind != signInType {
		return []string{string(credential)}
	}
	var out []string
	var walk func(any)
	walk = func(value any) {
		switch v := value.(type) {
		case string:
			if len(v) >= 12 {
				out = append(out, v)
			}
		case map[string]any:
			for _, item := range v {
				walk(item)
			}
		case []any:
			for _, item := range v {
				walk(item)
			}
		}
	}
	var parsed any
	if json.Unmarshal(credential, &parsed) != nil {
		parsed = strings.TrimSpace(string(credential))
	}
	walk(parsed)
	return out
}

// payload opens the agent's credentials for one run.
func (s *Service) payload(agent plannedAgent) (stepPayload, []string, error) {
	out := stepPayload{Agent: &stepAgent{agent.ID, agent.Type, agent.Version}, Held: map[string][]byte{}}
	var hidden []string
	runtime, ok := agentRuntimes[agent.Type]
	if !ok {
		return out, nil, fmt.Errorf("agent type %s cannot be deployed", agent.Type)
	}
	for i, provider := range agent.Providers {
		if s.OpenCredential == nil {
			return out, nil, errors.New("provider credentials are unavailable")
		}
		credential, err := s.OpenCredential(provider.Name, provider.Sealed)
		if err != nil {
			return out, nil, fmt.Errorf("the stored credential of provider %s could not be read", printable.Text(provider.Name))
		}
		hidden = append(hidden, secrets(provider.Type, credential)...)
		auth, err := runtime.auth(provider.Type, credential)
		if err != nil {
			return out, nil, err
		}
		if i == agent.Default {
			out.Auth, out.Model, out.Provider = auth, provider.Model, runtime.services[provider.Type]
		} else {
			out.Held[provider.Name] = auth
		}
	}
	return out, hidden, nil
}

// agentStep runs one step and returns what it reported as the reason when it
// failed. Its progress lines go to the operation as they arrive.
func agentStep(ctx context.Context, client *ssh.Client, step string, payload stepPayload, progress func(string)) error {
	encoded, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	session, err := client.NewSession()
	if err != nil {
		return errConnectionLost
	}
	defer session.Close()
	defer context.AfterFunc(ctx, func() { _ = client.Close() })()
	session.Stdin = strings.NewReader("PAYLOAD = '" + base64.StdEncoding.EncodeToString(encoded) + "'\n" + agentStepScript)
	output, err := session.StdoutPipe()
	if err != nil {
		return err
	}
	name := "-"
	if payload.Agent != nil {
		name = payload.Agent.ID
	}
	if err = session.Start("python3 - " + step + " " + shellQuote(name)); err != nil {
		return errConnectionLost
	}
	var reason, refused string
	lines := bufio.NewScanner(output)
	for lines.Scan() {
		kind, text, _ := strings.Cut(lines.Text(), " ")
		switch kind {
		case "LOG":
			progress(text)
		case "FAIL":
			reason = text
		case "MODEL":
			refused = text
		}
	}
	err = session.Wait()
	switch {
	case ctx.Err() != nil:
		return errors.New("the step did not finish in time")
	case refused != "":
		return &modelError{refused}
	case reason != "":
		return errors.New(reason)
	case err == nil:
		return nil
	}
	var exit *ssh.ExitError
	if errors.As(err, &exit) && exit.Signal() == "" {
		return fmt.Errorf("the step ended with status %d", exit.ExitStatus())
	}
	return errConnectionLost
}

var errConnectionLost = errors.New("the connection to the host was lost")

// modelError is a model request that was made and not answered: the program and
// its credentials are in place, so the run carries on and warns.
type modelError struct{ reason string }

func (e *modelError) Error() string { return e.reason }

func redactAll(message string, hidden []string) string {
	for _, secret := range hidden {
		message = redact.Secret(message, secret)
	}
	return message
}

// applyAgents brings the sandbox's user space in line with the plan: what is no
// longer in it is removed, every agent gets its program and credentials, and
// each agent that has a provider then asks its model once. One agent that fails
// does not stop the others; only a lost connection or the run's time limit does.
func (s *Service) applyAgents(ctx context.Context, id string, host operations.Host, user string, encrypted []byte, agents plan) ([]string, error) {
	client, err := s.sandboxClient(ctx, host, user, encrypted)
	if err != nil {
		return nil, err
	}
	defer client.Close()
	kept := stepPayload{}
	for _, agent := range agents {
		kept.Kept = append(kept.Kept, stepAgent{agent.ID, agent.Type, agent.Version})
	}
	s.step(id, "removing what is no longer in the sandbox")
	if err := agentStep(ctx, client, "prune", kept, func(line string) { s.log(id, line) }); err != nil {
		return nil, fmt.Errorf("removing what is no longer in the sandbox: %w", err)
	}
	type prepared struct {
		agent   plannedAgent
		payload stepPayload
		hidden  []string
	}
	var ready []prepared
	var failed, unanswered []string
	// run names the agent in what went wrong. lost is set when nothing more can
	// be done on this host.
	run := func(p prepared, step, label string) (message string, lost bool, refused bool) {
		prefix := "agent " + p.agent.Name + ": "
		err := agentStep(ctx, client, step, p.payload, func(line string) { s.log(id, prefix+redactAll(line, p.hidden)) })
		if err == nil {
			return "", false, false
		}
		var model *modelError
		return prefix + label + ": " + redactAll(err.Error(), p.hidden), errors.Is(err, errConnectionLost) || ctx.Err() != nil, errors.As(err, &model)
	}
	fail := func(message string) {
		s.settle(id, operations.StepFailed, message)
		failed = append(failed, message)
	}
	// outcome is what the run ends with: every agent's failure, and beside them
	// any model that did not answer, which a failed run keeps nowhere else.
	outcome := func(last ...string) error {
		return errors.New(strings.Join(slices.Concat(failed, unanswered, last), "; "))
	}
	for _, agent := range agents {
		payload, hidden, err := s.payload(agent)
		if err != nil {
			fail(fmt.Sprintf("agent %s: placing credentials: %s", agent.Name, err))
			continue
		}
		p := prepared{agent, payload, hidden}
		s.step(id, fmt.Sprintf("agent %s: installing %s %s", agent.Name, agentRuntimes[agent.Type].program, agent.Version))
		message, lost, _ := run(p, "install", "installing")
		if lost {
			return nil, outcome(message)
		}
		if message != "" {
			fail(message)
			continue
		}
		if len(agent.Providers) == 0 {
			s.step(id, "agent "+agent.Name+": it has no provider; removing any credential")
		} else {
			names := make([]string, len(agent.Providers))
			for i, provider := range agent.Providers {
				names[i] = printable.Text(provider.Name)
			}
			slices.Sort(names)
			s.step(id, fmt.Sprintf("agent %s: placing the credentials of %s; default provider %s", agent.Name, strings.Join(names, ", "), printable.Text(agent.Providers[agent.Default].Name)))
		}
		message, lost, _ = run(p, "credentials", "placing credentials")
		if lost {
			return nil, outcome(message)
		}
		if message != "" {
			fail(message)
			continue
		}
		ready = append(ready, p)
	}
	s.settle(id, operations.StepSucceeded, "")
	for _, p := range ready {
		if len(p.agent.Providers) == 0 {
			s.log(id, "warning: agent "+p.agent.Name+" has no provider and cannot reach a model; no request is made")
			continue
		}
		provider := p.agent.Providers[p.agent.Default]
		s.step(id, fmt.Sprintf("agent %s: requesting model %s through provider %s", p.agent.Name, provider.Model, printable.Text(provider.Name)))
		message, lost, refused := run(p, "check", "request to the model")
		switch {
		case message == "":
			s.settle(id, operations.StepSucceeded, "")
			s.log(id, "agent "+p.agent.Name+": the model answered")
		case refused:
			s.settle(id, operations.StepWarning, message)
			unanswered = append(unanswered, message)
		case lost:
			return nil, outcome(message)
		default:
			fail(message)
		}
	}
	if len(failed) > 0 {
		return nil, outcome()
	}
	return unanswered, nil
}

// AgentMigration keeps the warning a successful run can end with.
func AgentMigration() string {
	return `ALTER TABLE sandbox_hosts ADD COLUMN IF NOT EXISTS warning text NOT NULL DEFAULT '';
ALTER TABLE sandbox_operations ADD COLUMN IF NOT EXISTS warning text NOT NULL DEFAULT '';`
}

// LogMigration adds step results to stored sandbox logs.
func LogMigration() string {
	return `ALTER TABLE sandbox_operation_logs ADD COLUMN IF NOT EXISTS result text NOT NULL DEFAULT '', ADD COLUMN IF NOT EXISTS detail text NOT NULL DEFAULT '';`
}
