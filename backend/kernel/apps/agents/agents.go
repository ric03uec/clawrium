// Package agents owns the agents defined inside sandboxes. An agent belongs to
// one sandbox for its whole life and has any number of providers, one of them
// the default. An agent keeps listing a provider that was removed from
// Clawrium, marked as removed, and is Failed until it is taken off. Nothing here acts on a host: a change that matters there marks
// the sandbox Configured where it was Installed, the next sync applies it, and
// the reply names those hosts with the command to run.
package agents

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/ric03uec/clawrium/backend/kernel/apps/activity"
	"github.com/ric03uec/clawrium/backend/kernel/apps/operations"
	"net/http"
	"regexp"
	"slices"
	"sort"
	"strings"
	"time"
	"unicode"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

const maxRequest = 64 << 10

var (
	identifierPart = regexp.MustCompile(`[^a-z0-9]+`)
	versionFormat  = regexp.MustCompile(`^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?$`)
)

// Type is an agent type as held in the database, with the provider types it
// accepts.
type Type struct {
	Type           string   `json:"type"`
	Label          string   `json:"label"`
	DefaultVersion string   `json:"default_version"`
	ProviderTypes  []string `json:"provider_types"`
}

type Provider struct {
	Name    string `json:"name"`
	Type    string `json:"type"`
	Default bool   `json:"default"`
	Removed bool   `json:"removed"`
	Model   string `json:"model,omitempty"`
	Status  string `json:"status,omitempty"`
}

type Sandbox struct {
	Name       string `json:"name"`
	Identifier string `json:"identifier"`
}

// Host is the state of the agent's sandbox on one host.
type Host struct {
	Name        string `json:"name"`
	DisplayName string `json:"display_name"`
	State       string `json:"state"`
	Reason      string `json:"reason,omitempty"`
	// Warning is why this agent's model did not answer on this host.
	Warning string `json:"warning,omitempty"`
}

type Agent struct {
	Name            string     `json:"name"`
	Identifier      string     `json:"identifier"`
	Type            string     `json:"type"`
	Version         string     `json:"version"`
	Description     string     `json:"description"`
	State           string     `json:"state"`
	StateReason     string     `json:"state_reason"`
	DefaultProvider string     `json:"default_provider"`
	CreatedAt       string     `json:"created_at"`
	Sandbox         Sandbox    `json:"sandbox"`
	Providers       []Provider `json:"providers"`
	Hosts           []Host     `json:"hosts"`
	Warning         string     `json:"warning,omitempty"`
}

type createRequest struct {
	Name            string   `json:"name"`
	Type            string   `json:"type"`
	Sandbox         string   `json:"sandbox"`
	Version         string   `json:"version"`
	Description     string   `json:"description"`
	Providers       []string `json:"providers"`
	DefaultProvider string   `json:"default_provider"`
}

// SyncNeeded is a host the agent's sandbox must be synced on, after a change.
type SyncNeeded struct {
	Host    string `json:"host"`
	Command string `json:"command"`
}

// Change is an agent as a create, edit or delete left it.
type Change struct {
	Agent     Agent
	NeedsSync []SyncNeeded
}

// editRequest changes an agent. Provider additions are applied first, then
// removals, then the default, all or nothing with the rest. Only the version
// and the providers matter on a host.
type editRequest struct {
	Name            *string  `json:"name"`
	Version         *string  `json:"version"`
	Description     *string  `json:"description"`
	AddProviders    []string `json:"add_providers"`
	RemoveProviders []string `json:"remove_providers"`
	DefaultProvider string   `json:"default_provider"`
}

// deleteRequest is what the operator was shown and confirmed.
type deleteRequest struct {
	ConfirmName string   `json:"confirm_name"`
	Hosts       []string `json:"hosts"`
}

// rejection is an error whose message is safe to show and has its own status.
type rejection struct {
	status int
	reason string
}

func (r rejection) Error() string { return r.reason }

func reject(status int, format string, args ...any) error {
	return rejection{status, fmt.Sprintf(format, args...)}
}

type Service struct{ DB *pgxpool.Pool }

// Migration holds which provider types each agent type accepts as data. The
// agent_records view is the one definition of an agent's state and its reason;
// every surface that shows an agent reads it.
func Migration() string {
	return `
CREATE TABLE IF NOT EXISTS agent_types (type text PRIMARY KEY, label text NOT NULL, default_version text NOT NULL);
CREATE TABLE IF NOT EXISTS agent_type_providers (agent_type text NOT NULL REFERENCES agent_types(type) ON DELETE CASCADE, provider_type text NOT NULL, PRIMARY KEY(agent_type,provider_type));
INSERT INTO agent_types(type,label,default_version) VALUES ('codex','Codex','0.180.0') ON CONFLICT DO NOTHING;
INSERT INTO agent_type_providers(agent_type,provider_type) VALUES ('codex','codex-chatgpt'),('codex','codex-api-key') ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS agents (
 identifier text PRIMARY KEY,
 name text NOT NULL UNIQUE,
 type text NOT NULL REFERENCES agent_types(type),
 sandbox_identifier text NOT NULL REFERENCES sandboxes(identifier) ON DELETE CASCADE,
 version text NOT NULL,
 description text NOT NULL DEFAULT '',
 default_provider text,
 created_at timestamptz NOT NULL DEFAULT now(),
 CONSTRAINT agents_one_per_type UNIQUE(sandbox_identifier,type)
);
CREATE TABLE IF NOT EXISTS agent_providers (
 agent_identifier text NOT NULL REFERENCES agents(identifier) ON DELETE CASCADE,
 provider_name text NOT NULL REFERENCES providers(name) ON UPDATE CASCADE,
 position bigserial,
 PRIMARY KEY(agent_identifier,provider_name)
);
CREATE OR REPLACE VIEW agent_records AS
 SELECT a.identifier, a.name, a.type, a.version, a.description, coalesce(a.default_provider,'') AS default_provider, a.created_at,
   s.identifier AS sandbox_identifier, s.name AS sandbox_name,
   CASE WHEN p.held THEN 'configured' ELSE 'created' END AS state,
   CASE WHEN p.held THEN '' ELSE 'it has no provider' END AS state_reason
 FROM agents a
 JOIN sandboxes s ON s.identifier=a.sandbox_identifier
 CROSS JOIN LATERAL (SELECT EXISTS(SELECT 1 FROM agent_providers x WHERE x.agent_identifier=a.identifier) AS held) p;
`
}

// RemovalMigration lets an agent keep listing a provider that was removed.
// removed_type is null while the provider exists, and holds its type afterwards,
// so a later provider of the same name is never taken for it.
func RemovalMigration() string {
	return `
ALTER TABLE agent_providers ADD COLUMN IF NOT EXISTS removed_type text;
ALTER TABLE agent_providers DROP CONSTRAINT IF EXISTS agent_providers_provider_name_fkey;
CREATE OR REPLACE VIEW agent_records AS
 SELECT a.identifier, a.name, a.type, a.version, a.description, coalesce(a.default_provider,'') AS default_provider, a.created_at,
   s.identifier AS sandbox_identifier, s.name AS sandbox_name,
   CASE WHEN p.removed>0 THEN 'failed' WHEN p.held>0 THEN 'configured' ELSE 'created' END AS state,
   CASE WHEN p.removed=1 THEN 'provider ' || p.names || ' was removed'
        WHEN p.removed>1 THEN 'providers ' || p.names || ' were removed'
        WHEN p.held=0 THEN 'it has no provider' ELSE '' END AS state_reason
 FROM agents a
 JOIN sandboxes s ON s.identifier=a.sandbox_identifier
 CROSS JOIN LATERAL (SELECT count(*) AS held, count(x.removed_type) AS removed,
   string_agg(x.provider_name, ', ' ORDER BY x.position) FILTER (WHERE x.removed_type IS NOT NULL) AS names
   FROM agent_providers x WHERE x.agent_identifier=a.identifier) p;
`
}

// CompatibilityMigration fixes which agent types, provider types and pairs
// exist. Every provider an agent lists carries both types, tied by foreign keys
// to the agent, to the provider while it exists, and to the allowed pairs, so no
// write can store a pair that is not allowed. live_name is null once a provider
// is removed, which releases only the tie to the removed provider.
func CompatibilityMigration() string {
	return `
CREATE TABLE provider_types (type text PRIMARY KEY);
INSERT INTO provider_types(type) VALUES ('codex-chatgpt'),('codex-api-key'),('openrouter-api-key'),('claude-api-key');
INSERT INTO agent_types(type,label,default_version) VALUES ('pi','Pi',''),('claude-code','Claude Code','') ON CONFLICT DO NOTHING;
INSERT INTO agent_type_providers(agent_type,provider_type) VALUES
 ('codex','codex-chatgpt'),('codex','codex-api-key'),
 ('pi','codex-api-key'),('pi','openrouter-api-key'),('pi','claude-api-key'),
 ('claude-code','claude-api-key') ON CONFLICT DO NOTHING;
ALTER TABLE agent_type_providers ADD CONSTRAINT agent_type_providers_provider_type_fkey FOREIGN KEY (provider_type) REFERENCES provider_types(type);
ALTER TABLE providers ADD CONSTRAINT providers_type_fkey FOREIGN KEY (type) REFERENCES provider_types(type),
 ADD CONSTRAINT providers_name_type_key UNIQUE (name,type);
ALTER TABLE agents ADD CONSTRAINT agents_identifier_type_key UNIQUE (identifier,type);
ALTER TABLE agent_providers ADD COLUMN agent_type text, ADD COLUMN provider_type text,
 ADD COLUMN live_name text GENERATED ALWAYS AS (CASE WHEN removed_type IS NULL THEN provider_name END) STORED;
UPDATE agent_providers x SET agent_type=a.type,
 provider_type=coalesce(x.removed_type, (SELECT p.type FROM providers p WHERE p.name=x.provider_name))
 FROM agents a WHERE a.identifier=x.agent_identifier;
ALTER TABLE agent_providers ALTER COLUMN agent_type SET NOT NULL, ALTER COLUMN provider_type SET NOT NULL,
 ADD CONSTRAINT agent_providers_removed_type_check CHECK (removed_type IS NULL OR removed_type=provider_type),
 ADD CONSTRAINT agent_providers_agent_fkey FOREIGN KEY (agent_identifier,agent_type) REFERENCES agents(identifier,type) ON UPDATE CASCADE ON DELETE CASCADE,
 ADD CONSTRAINT agent_providers_provider_fkey FOREIGN KEY (live_name,provider_type) REFERENCES providers(name,type),
 ADD CONSTRAINT agent_providers_accepted_fkey FOREIGN KEY (agent_type,provider_type) REFERENCES agent_type_providers(agent_type,provider_type);
`
}

// PiMigration pins the version a new Pi agent gets.
func PiMigration() string {
	return `UPDATE agent_types SET default_version='1.11.0' WHERE type='pi';`
}

// ClaudeCodeMigration pins the version a new Claude Code agent gets.
func ClaudeCodeMigration() string {
	return `UPDATE agent_types SET default_version='2.1.352' WHERE type='claude-code';`
}

// Names are shown and typed by operators; the identifier derived from one is
// the agent's address.
func validName(name string) (string, error) {
	if name == "" || len(name) > 120 {
		return "", reject(http.StatusBadRequest, "agent name is required and must be at most 120 characters")
	}
	if strings.Contains(name, "/") || strings.ContainsFunc(name, unicode.IsControl) || name == "." || name == ".." {
		return "", reject(http.StatusBadRequest, "agent name must not contain / or control characters, or be . or ..")
	}
	id := strings.Trim(identifierPart.ReplaceAllString(strings.ToLower(name), "-"), "-")
	if id == "" || len(id) > 63 {
		return "", reject(http.StatusBadRequest, "agent name must produce an identifier of 1 to 63 lowercase letters, numbers, or hyphens")
	}
	if id == "new" {
		return "", reject(http.StatusBadRequest, `"new" is reserved and cannot be an agent name`)
	}
	return id, nil
}

// nextDefault picks the default after removals. held is the agent's providers
// in the order they were added, before the removal. When the default is taken
// off, the one that follows it takes over, wrapping to the first.
func nextDefault(held []string, current string, removed []string) string {
	start := max(slices.Index(held, current), 0)
	for i := range held {
		if candidate := held[(start+i)%len(held)]; !slices.Contains(removed, candidate) {
			return candidate
		}
	}
	return ""
}

// defaultAfter is the default once takenOff are gone. It stays unless it is one
// of them; then a provider that still exists takes over before a removed one.
func defaultAfter(held []string, current string, takenOff, removed []string) string {
	if current != "" && !slices.Contains(takenOff, current) {
		return current
	}
	if next := nextDefault(held, current, slices.Concat(takenOff, removed)); next != "" {
		return next
	}
	return nextDefault(held, current, takenOff)
}

func syncNeeded(sandbox string, hosts []string) []SyncNeeded {
	out := make([]SyncNeeded, 0, len(hosts))
	for _, host := range hosts {
		out = append(out, SyncNeeded{host, "clawctl sandbox sync " + sandbox + " --host " + host})
	}
	return out
}

func validVersion(version, example string) error {
	if !versionFormat.MatchString(version) || len(version) > 64 {
		return reject(http.StatusBadRequest, "agent version must look like %s", example)
	}
	return nil
}

func twice(names []string) (string, bool) {
	for i, name := range names {
		if slices.Contains(names[:i], name) {
			return name, true
		}
	}
	return "", false
}

type queryer interface {
	Query(context.Context, string, ...any) (pgx.Rows, error)
}

func (s *Service) Types(ctx context.Context) ([]Type, error) {
	rows, err := s.DB.Query(ctx, `SELECT t.type, t.label, t.default_version,
	 ARRAY(SELECT p.provider_type FROM agent_type_providers p WHERE p.agent_type=t.type ORDER BY 1)
	 FROM agent_types t ORDER BY array_position(ARRAY['codex','pi','claude-code'], t.type), t.type`)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowToStructByPos[Type])
}

const projection = `SELECT r.name, r.identifier, r.type, r.version, r.description, r.state, r.state_reason,
 r.default_provider, r.created_at, r.sandbox_name, r.sandbox_identifier,
 COALESCE((SELECT jsonb_agg(jsonb_build_object('name', x.provider_name, 'type', coalesce(x.removed_type, p.type), 'default', x.provider_name=r.default_provider, 'removed', x.removed_type IS NOT NULL,
   'model', coalesce(p.default_model,''), 'status', coalesce(p.check_status,'')) ORDER BY x.position)
   FROM agent_providers x LEFT JOIN providers p ON p.name=x.provider_name AND x.removed_type IS NULL WHERE x.agent_identifier=r.identifier), '[]'::jsonb),
 COALESCE((SELECT jsonb_agg(jsonb_build_object('name', h.host_name, 'display_name', coalesce(nullif(m.name,''), h.host_name), 'state', h.state, 'reason', h.reason, 'warning', h.warning) ORDER BY h.host_name)
   FROM sandbox_hosts h JOIN hosts m ON m.id=h.host_name WHERE h.sandbox_name=r.sandbox_name), '[]'::jsonb)
 FROM agent_records r`

func scan(row pgx.CollectableRow) (Agent, error) {
	var a Agent
	var providers, hosts []byte
	var created time.Time
	if err := row.Scan(&a.Name, &a.Identifier, &a.Type, &a.Version, &a.Description, &a.State, &a.StateReason,
		&a.DefaultProvider, &created, &a.Sandbox.Name, &a.Sandbox.Identifier, &providers, &hosts); err != nil {
		return a, err
	}
	a.CreatedAt = created.UTC().Format(time.RFC3339Nano)
	if err := json.Unmarshal(providers, &a.Providers); err != nil {
		return a, err
	}
	if err := json.Unmarshal(hosts, &a.Hosts); err != nil {
		return a, err
	}
	for i := range a.Hosts {
		a.Hosts[i].Warning = operations.AgentWarning(a.Hosts[i].Warning, a.Name)
		if a.Warning == "" {
			a.Warning = a.Hosts[i].Warning
		}
	}
	return a, nil
}

func query(ctx context.Context, q queryer, suffix string, args ...any) ([]Agent, error) {
	rows, err := q.Query(ctx, projection+" "+suffix, args...)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, scan)
}

// Get finds an agent by its name or identifier.
func (s *Service) Get(ctx context.Context, ref string) (*Agent, error) {
	found, err := query(ctx, s.DB, "WHERE r.identifier=$1 OR r.name=$1", ref)
	if err != nil {
		return nil, err
	}
	if len(found) == 0 {
		return nil, reject(http.StatusNotFound, "agent not found")
	}
	return &found[0], nil
}

// List returns every agent, or those of one sandbox given by name or identifier.
func (s *Service) List(ctx context.Context, sandbox string) ([]Agent, error) {
	if sandbox == "" {
		return query(ctx, s.DB, "ORDER BY r.created_at,r.identifier")
	}
	var id string
	err := s.DB.QueryRow(ctx, "SELECT identifier FROM sandboxes WHERE name=$1 OR identifier=$1", sandbox).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, reject(http.StatusNotFound, "sandbox not found")
	}
	if err != nil {
		return nil, err
	}
	return query(ctx, s.DB, "WHERE r.sandbox_identifier=$1 ORDER BY r.created_at,r.identifier", id)
}

// lockSandbox holds the sandbox for the change, so it cannot be deleted under it.
func lockSandbox(ctx context.Context, tx pgx.Tx, ref string) (name, identifier string, err error) {
	var deleting bool
	err = tx.QueryRow(ctx, "SELECT name,identifier,deleting FROM sandboxes WHERE name=$1 OR identifier=$1 FOR UPDATE", ref).Scan(&name, &identifier, &deleting)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", "", reject(http.StatusNotFound, "sandbox not found")
	}
	if err == nil && deleting {
		err = reject(http.StatusConflict, "sandbox deletion is already running")
	}
	return name, identifier, err
}

// markConfigured marks the sandbox where it was Installed, and returns every
// host that now needs a sync to get the change.
func markConfigured(ctx context.Context, tx pgx.Tx, sandboxName string) ([]string, error) {
	if _, err := tx.Exec(ctx, "UPDATE sandbox_hosts SET state='configured', reason='' WHERE sandbox_name=$1 AND state='installed'", sandboxName); err != nil {
		return nil, err
	}
	rows, err := tx.Query(ctx, "SELECT host_name FROM sandbox_hosts WHERE sandbox_name=$1 AND state='configured' ORDER BY host_name", sandboxName)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowTo[string])
}

// lockAgentNames serializes creations and renames. A name and an identifier
// share one namespace, so a reference is never ambiguous.
func lockAgentNames(ctx context.Context, tx pgx.Tx) error {
	_, err := tx.Exec(ctx, "SELECT pg_advisory_xact_lock(hashtext('clawrium.agents'))")
	return err
}

// addProvider refuses a provider the agent type does not accept, naming the
// types it does.
func addProvider(ctx context.Context, tx pgx.Tx, agent, agentType, provider string) error {
	var providerType string
	var accepted []string
	err := tx.QueryRow(ctx, `SELECT p.type, ARRAY(SELECT provider_type FROM agent_type_providers WHERE agent_type=$2 ORDER BY 1)
	 FROM providers p WHERE p.name=$1 FOR SHARE`, provider, agentType).Scan(&providerType, &accepted)
	if errors.Is(err, pgx.ErrNoRows) {
		return reject(http.StatusNotFound, "provider %q not found", provider)
	}
	if err != nil {
		return err
	}
	if !slices.Contains(accepted, providerType) {
		return reject(http.StatusUnprocessableEntity, "provider %q is of type %s, which a %s agent does not accept; accepted provider types: %s",
			provider, providerType, agentType, strings.Join(accepted, ", "))
	}
	_, err = tx.Exec(ctx, "INSERT INTO agent_providers(agent_identifier,provider_name,agent_type,provider_type) VALUES($1,$2,$3,$4)", agent, provider, agentType, providerType)
	return err
}

// agentRecord is the activity record of a change to an agent.
func agentRecord(identifier, name, action string) activity.Record {
	return activity.Record{Kind: activity.Agent, Object: identifier, Name: name, Action: action}
}

func (s *Service) Create(ctx context.Context, req createRequest) (*Change, error) {
	types, err := s.Types(ctx)
	if err != nil {
		return nil, err
	}
	index := slices.IndexFunc(types, func(t Type) bool { return t.Type == req.Type })
	if index < 0 {
		supported := make([]string, len(types))
		for i, t := range types {
			supported[i] = t.Type
		}
		return nil, reject(http.StatusBadRequest, "unsupported agent type %q; supported types: %s", req.Type, strings.Join(supported, ", "))
	}
	name := strings.TrimSpace(req.Name)
	id, err := validName(name)
	if err != nil {
		return nil, err
	}
	version := req.Version
	if version == "" {
		version = types[index].DefaultVersion
	}
	if err := validVersion(version, types[index].DefaultVersion); err != nil {
		return nil, err
	}
	if strings.TrimSpace(req.Sandbox) == "" {
		return nil, reject(http.StatusBadRequest, "a sandbox is required")
	}
	if repeated, ok := twice(req.Providers); ok {
		return nil, reject(http.StatusBadRequest, "provider %q is given twice", repeated)
	}
	chosen := req.DefaultProvider
	if chosen == "" && len(req.Providers) > 0 {
		chosen = req.Providers[0]
	}
	if chosen != "" && !slices.Contains(req.Providers, chosen) {
		return nil, reject(http.StatusBadRequest, "default provider %q is not one of the agent's providers", chosen)
	}
	tx, err := s.DB.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)
	sandboxName, sandboxID, err := lockSandbox(ctx, tx, req.Sandbox)
	if err != nil {
		return nil, err
	}
	if err := lockAgentNames(ctx, tx); err != nil {
		return nil, err
	}
	duplicate := reject(http.StatusConflict, "an agent named %q or with the identifier %q already exists", name, id)
	var exists bool
	if err := tx.QueryRow(ctx, "SELECT EXISTS(SELECT 1 FROM agents WHERE name IN ($1,$2) OR identifier IN ($1,$2))", name, id).Scan(&exists); err != nil {
		return nil, err
	}
	if exists {
		return nil, duplicate
	}
	_, err = tx.Exec(ctx, "INSERT INTO agents(identifier,name,type,sandbox_identifier,version,description,default_provider) VALUES($1,$2,$3,$4,$5,$6,nullif($7,''))",
		id, name, req.Type, sandboxID, version, req.Description, chosen)
	if err != nil {
		var pg *pgconn.PgError
		if errors.As(err, &pg) && pg.ConstraintName == "agents_one_per_type" {
			return nil, reject(http.StatusConflict, "sandbox %q already has a %s agent; a sandbox holds at most one agent of each type", sandboxName, types[index].Label)
		}
		if errors.As(err, &pg) && pg.Code == "23505" {
			return nil, duplicate
		}
		return nil, err
	}
	for _, provider := range req.Providers {
		if err := addProvider(ctx, tx, id, req.Type, provider); err != nil {
			return nil, err
		}
	}
	hosts, err := markConfigured(ctx, tx, sandboxName)
	if err != nil {
		return nil, err
	}
	if err := activity.Write(ctx, tx, agentRecord(id, name, activity.Create)); err != nil {
		return nil, err
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	return s.changed(ctx, id, sandboxID, hosts)
}

func (s *Service) changed(ctx context.Context, id, sandboxID string, hosts []string) (*Change, error) {
	agent, err := s.Get(ctx, id)
	if err != nil {
		return nil, err
	}
	return &Change{*agent, syncNeeded(sandboxID, hosts)}, nil
}

// locked is an agent held for a change, with the sandbox it belongs to.
type locked struct {
	id, name, kind, version, defaultProvider string
	description                              string
	sandboxName, sandboxID                   string
}

// lockAgent finds an agent and holds it for the transaction. The sandbox is
// locked before the agent, the order a sandbox delete takes.
func (s *Service) lockAgent(ctx context.Context, tx pgx.Tx, ref string) (locked, error) {
	var a locked
	current, err := s.Get(ctx, ref)
	if err != nil {
		return a, err
	}
	a.id = current.Identifier
	if a.sandboxName, a.sandboxID, err = lockSandbox(ctx, tx, current.Sandbox.Identifier); err != nil {
		return a, err
	}
	err = tx.QueryRow(ctx, "SELECT name,type,version,coalesce(default_provider,''),description FROM agents WHERE identifier=$1 FOR UPDATE", a.id).
		Scan(&a.name, &a.kind, &a.version, &a.defaultProvider, &a.description)
	if errors.Is(err, pgx.ErrNoRows) {
		return a, reject(http.StatusNotFound, "agent not found")
	}
	return a, err
}

func rename(ctx context.Context, tx pgx.Tx, id, name string) error {
	if err := lockAgentNames(ctx, tx); err != nil {
		return err
	}
	duplicate := reject(http.StatusConflict, "an agent named %q or with the identifier %q already exists", name, name)
	var exists bool
	if err := tx.QueryRow(ctx, "SELECT EXISTS(SELECT 1 FROM agents WHERE identifier<>$1 AND (name=$2 OR identifier=$2))", id, name).Scan(&exists); err != nil {
		return err
	}
	if exists {
		return duplicate
	}
	_, err := tx.Exec(ctx, "UPDATE agents SET name=$2 WHERE identifier=$1", id, name)
	var pg *pgconn.PgError
	if errors.As(err, &pg) && pg.Code == "23505" {
		return duplicate
	}
	return err
}

// Edit changes an agent. Only a new version or a change to its providers or
// default marks the sandbox; a request that leaves them as they were, or only
// renames or describes the agent, changes nothing on any host.
func (s *Service) Edit(ctx context.Context, ref string, req editRequest) (*Change, error) {
	if req.Name == nil && req.Version == nil && req.Description == nil &&
		len(req.AddProviders) == 0 && len(req.RemoveProviders) == 0 && req.DefaultProvider == "" {
		return nil, reject(http.StatusBadRequest, "agent edit requires at least one change")
	}
	for _, names := range [][]string{req.AddProviders, req.RemoveProviders} {
		if repeated, ok := twice(names); ok {
			return nil, reject(http.StatusBadRequest, "provider %q is given twice", repeated)
		}
	}
	var name string
	if req.Name != nil {
		name = strings.TrimSpace(*req.Name)
		if _, err := validName(name); err != nil {
			return nil, err
		}
	}
	tx, err := s.DB.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)
	a, err := s.lockAgent(ctx, tx, ref)
	if err != nil {
		return nil, err
	}
	var changes []string
	now := a.name
	if req.Name != nil && name != a.name {
		if err := rename(ctx, tx, a.id, name); err != nil {
			return nil, err
		}
		now = name
		changes = append(changes, "Renamed from "+a.name)
	}
	if req.Description != nil {
		if *req.Description != a.description {
			changes = append(changes, "Description changed")
		}
		if _, err := tx.Exec(ctx, "UPDATE agents SET description=$2 WHERE identifier=$1", a.id, *req.Description); err != nil {
			return nil, err
		}
	}
	newVersion := false
	if req.Version != nil {
		types, err := s.Types(ctx)
		if err != nil {
			return nil, err
		}
		index := slices.IndexFunc(types, func(t Type) bool { return t.Type == a.kind })
		if index < 0 {
			return nil, fmt.Errorf("agent type %q is not held", a.kind)
		}
		if err := validVersion(*req.Version, types[index].DefaultVersion); err != nil {
			return nil, err
		}
		newVersion = *req.Version != a.version
		if newVersion {
			changes = append(changes, "Version changed")
		}
		if _, err := tx.Exec(ctx, "UPDATE agents SET version=$2 WHERE identifier=$1", a.id, *req.Version); err != nil {
			return nil, err
		}
	}
	rows, err := tx.Query(ctx, "SELECT provider_name, removed_type IS NOT NULL FROM agent_providers WHERE agent_identifier=$1 ORDER BY position", a.id)
	if err != nil {
		return nil, err
	}
	var held, removed []string
	var listed string
	var gone bool
	if _, err := pgx.ForEachRow(rows, []any{&listed, &gone}, func() error {
		held = append(held, listed)
		if gone {
			removed = append(removed, listed)
		}
		return nil
	}); err != nil {
		return nil, err
	}
	for _, provider := range req.AddProviders {
		if slices.Contains(removed, provider) {
			return nil, reject(http.StatusConflict, "the agent still lists the deleted provider %q; remove it before adding another of that name", provider)
		}
		if slices.Contains(held, provider) {
			return nil, reject(http.StatusConflict, "the agent already has provider %q", provider)
		}
		if err := addProvider(ctx, tx, a.id, a.kind, provider); err != nil {
			return nil, err
		}
		held = append(held, provider)
		changes = append(changes, "Provider "+provider+" added")
	}
	for _, provider := range req.RemoveProviders {
		if !slices.Contains(held, provider) {
			return nil, reject(http.StatusNotFound, "the agent does not have provider %q", provider)
		}
		if _, err := tx.Exec(ctx, "DELETE FROM agent_providers WHERE agent_identifier=$1 AND provider_name=$2", a.id, provider); err != nil {
			return nil, err
		}
		changes = append(changes, "Provider "+provider+" removed")
	}
	next := defaultAfter(held, a.defaultProvider, req.RemoveProviders, removed)
	if req.DefaultProvider != "" {
		if !slices.Contains(held, req.DefaultProvider) || slices.Contains(req.RemoveProviders, req.DefaultProvider) {
			return nil, reject(http.StatusBadRequest, "default provider %q is not one of the agent's providers", req.DefaultProvider)
		}
		if slices.Contains(removed, req.DefaultProvider) {
			return nil, reject(http.StatusBadRequest, "provider %q was deleted and cannot be the default", req.DefaultProvider)
		}
		next = req.DefaultProvider
	}
	if _, err := tx.Exec(ctx, "UPDATE agents SET default_provider=nullif($2,'') WHERE identifier=$1", a.id, next); err != nil {
		return nil, err
	}
	var hosts []string
	if newVersion || len(req.AddProviders) > 0 || len(req.RemoveProviders) > 0 || next != a.defaultProvider {
		if hosts, err = markConfigured(ctx, tx, a.sandboxName); err != nil {
			return nil, err
		}
	}
	if next != a.defaultProvider {
		changes = append(changes, "Default provider changed")
	}
	if len(changes) > 0 {
		record := agentRecord(a.id, now, activity.Edit)
		record.Summary = activity.Changes(changes)
		if err := activity.Write(ctx, tx, record); err != nil {
			return nil, err
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	return s.changed(ctx, a.id, a.sandboxID, hosts)
}

// Delete removes an agent from Clawrium, and returns it as it last was. The
// request repeats the name and the hosts the operator was shown; if either has
// changed since, nothing is deleted and they decide again.
func (s *Service) Delete(ctx context.Context, ref string, req deleteRequest) (*Change, error) {
	tx, err := s.DB.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)
	a, err := s.lockAgent(ctx, tx, ref)
	if err != nil {
		return nil, err
	}
	if req.ConfirmName != a.name {
		return nil, reject(http.StatusConflict, "agent delete confirmation must match the agent name %q", a.name)
	}
	rows, err := tx.Query(ctx, "SELECT host_name FROM sandbox_hosts WHERE sandbox_name=$1", a.sandboxName)
	if err != nil {
		return nil, err
	}
	actual, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		return nil, err
	}
	slices.Sort(actual)
	slices.Sort(req.Hosts)
	if !slices.Equal(actual, req.Hosts) {
		return nil, reject(http.StatusConflict, "the hosts of the agent's sandbox changed; confirm the current hosts: %s", cmp.Or(strings.Join(actual, ", "), "none"))
	}
	hosts, err := markConfigured(ctx, tx, a.sandboxName)
	if err != nil {
		return nil, err
	}
	deleted, err := query(ctx, tx, "WHERE r.identifier=$1", a.id)
	if err != nil {
		return nil, err
	}
	if _, err := tx.Exec(ctx, "DELETE FROM agents WHERE identifier=$1", a.id); err != nil {
		return nil, err
	}
	if err := activity.Write(ctx, tx, agentRecord(a.id, a.name, activity.Delete)); err != nil {
		return nil, err
	}
	if err := activity.Forget(ctx, tx, activity.Agent, a.id); err != nil {
		return nil, err
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	return &Change{deleted[0], syncNeeded(a.sandboxID, hosts)}, nil
}

func write(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(body)
}

func writeError(w http.ResponseWriter, err error) {
	var r rejection
	if !errors.As(err, &r) {
		r = rejection{http.StatusInternalServerError, "the agent request could not be completed"}
	}
	write(w, r.status, map[string]string{"error": r.reason})
}

// decode refuses fields it does not know, naming the two that can never change.
func decode(w http.ResponseWriter, r *http.Request, into any, fixed ...string) error {
	var raw map[string]json.RawMessage
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, maxRequest)).Decode(&raw) != nil {
		return reject(http.StatusBadRequest, "invalid agent request")
	}
	keys := make([]string, 0, len(raw))
	for key := range raw {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	for _, key := range keys {
		if slices.Contains(fixed, key) && key == "sandbox" {
			return reject(http.StatusBadRequest, "an agent cannot be moved to another sandbox")
		}
		if slices.Contains(fixed, key) {
			return reject(http.StatusBadRequest, "an agent's %s cannot be changed", key)
		}
	}
	body, err := json.Marshal(raw)
	if err != nil {
		return err
	}
	decoder := json.NewDecoder(strings.NewReader(string(body)))
	decoder.DisallowUnknownFields()
	if decoder.Decode(into) != nil {
		return reject(http.StatusBadRequest, "invalid agent request")
	}
	return nil
}

func (s *Service) TypesHandler(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		write(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	types, err := s.Types(r.Context())
	if err != nil {
		writeError(w, err)
		return
	}
	write(w, http.StatusOK, map[string]any{"agent_types": types})
}

// Handler serves /api/agents and /api/agents/{name or identifier}.
func (s *Service) Handler(w http.ResponseWriter, r *http.Request) {
	ref := strings.TrimPrefix(strings.TrimPrefix(r.URL.Path, "/api/agents"), "/")
	respond := func(status int, key string, body any, err error) {
		if err != nil {
			writeError(w, err)
			return
		}
		write(w, status, map[string]any{key: body})
	}
	changed := func(status int, change *Change, err error) {
		if err != nil {
			writeError(w, err)
			return
		}
		body := map[string]any{"agent": change.Agent, "needs_sync": change.NeedsSync}
		if r.Method == http.MethodDelete {
			body["deleted"] = true
		}
		write(w, status, body)
	}
	switch {
	case strings.Contains(ref, "/"):
		write(w, http.StatusNotFound, map[string]string{"error": "not found"})
	case ref == "" && r.Method == http.MethodGet:
		list, err := s.List(r.Context(), r.URL.Query().Get("sandbox"))
		respond(http.StatusOK, "agents", list, err)
	case ref == "" && r.Method == http.MethodPost:
		var req createRequest
		if err := decode(w, r, &req); err != nil {
			writeError(w, err)
			return
		}
		change, err := s.Create(r.Context(), req)
		changed(http.StatusCreated, change, err)
	case ref != "" && r.Method == http.MethodGet:
		agent, err := s.Get(r.Context(), ref)
		respond(http.StatusOK, "agent", agent, err)
	case ref != "" && r.Method == http.MethodPatch:
		var req editRequest
		if err := decode(w, r, &req, "sandbox", "type", "identifier"); err != nil {
			writeError(w, err)
			return
		}
		change, err := s.Edit(r.Context(), ref, req)
		changed(http.StatusOK, change, err)
	case ref != "" && r.Method == http.MethodDelete:
		var req deleteRequest
		if err := decode(w, r, &req); err != nil {
			writeError(w, err)
			return
		}
		change, err := s.Delete(r.Context(), ref, req)
		changed(http.StatusOK, change, err)
	default:
		write(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
	}
}
