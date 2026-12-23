// Package agents owns the agents defined inside sandboxes. An agent belongs to
// one sandbox for its whole life and has any number of providers, one of them
// the default. Nothing here acts on a host: a change marks the sandbox
// Configured where it was Installed, and the next sync applies it.
package agents

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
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

// editRequest changes an agent's providers. Additions are applied first, then
// removals, then the default, all or nothing.
type editRequest struct {
	AddProviders    []string `json:"add_providers"`
	RemoveProviders []string `json:"remove_providers"`
	DefaultProvider string   `json:"default_provider"`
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
	 FROM agent_types t ORDER BY t.type`)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowToStructByPos[Type])
}

const projection = `SELECT r.name, r.identifier, r.type, r.version, r.description, r.state, r.state_reason,
 r.default_provider, r.created_at, r.sandbox_name, r.sandbox_identifier,
 COALESCE((SELECT jsonb_agg(jsonb_build_object('name', p.name, 'type', p.type, 'default', p.name=r.default_provider) ORDER BY x.position)
   FROM agent_providers x JOIN providers p ON p.name=x.provider_name WHERE x.agent_identifier=r.identifier), '[]'::jsonb),
 COALESCE((SELECT jsonb_agg(jsonb_build_object('name', h.host_name, 'display_name', coalesce(nullif(m.name,''), h.host_name), 'state', h.state, 'reason', h.reason) ORDER BY h.host_name)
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
	return a, json.Unmarshal(hosts, &a.Hosts)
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
		return query(ctx, s.DB, "ORDER BY r.name")
	}
	var id string
	err := s.DB.QueryRow(ctx, "SELECT identifier FROM sandboxes WHERE name=$1 OR identifier=$1", sandbox).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, reject(http.StatusNotFound, "sandbox not found")
	}
	if err != nil {
		return nil, err
	}
	return query(ctx, s.DB, "WHERE r.sandbox_identifier=$1 ORDER BY r.name", id)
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

func markConfigured(ctx context.Context, tx pgx.Tx, sandboxName string) error {
	_, err := tx.Exec(ctx, "UPDATE sandbox_hosts SET state='configured', reason='' WHERE sandbox_name=$1 AND state='installed'", sandboxName)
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
	_, err = tx.Exec(ctx, "INSERT INTO agent_providers(agent_identifier,provider_name) VALUES($1,$2)", agent, provider)
	return err
}

func (s *Service) Create(ctx context.Context, req createRequest) (*Agent, error) {
	types, err := s.Types(ctx)
	if err != nil {
		return nil, err
	}
	index := slices.IndexFunc(types, func(t Type) bool { return t.Type == req.Type })
	if index < 0 {
		var supported []string
		for _, t := range types {
			supported = append(supported, t.Type)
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
	if !versionFormat.MatchString(version) || len(version) > 64 {
		return nil, reject(http.StatusBadRequest, "agent version must look like %s", types[index].DefaultVersion)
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
	// A name and an identifier share one namespace, so a reference is never
	// ambiguous. Creations are rare enough to take one lock for all of them.
	if _, err := tx.Exec(ctx, "SELECT pg_advisory_xact_lock(hashtext('clawrium.agents'))"); err != nil {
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
	if err := markConfigured(ctx, tx, sandboxName); err != nil {
		return nil, err
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	return s.Get(ctx, id)
}

// Edit changes the providers of an agent. A request that leaves them and the
// default as they were changes nothing on the sandbox either.
func (s *Service) Edit(ctx context.Context, ref string, req editRequest) (*Agent, error) {
	if len(req.AddProviders) == 0 && len(req.RemoveProviders) == 0 && req.DefaultProvider == "" {
		return nil, reject(http.StatusBadRequest, "agent edit requires at least one change")
	}
	for _, names := range [][]string{req.AddProviders, req.RemoveProviders} {
		if repeated, ok := twice(names); ok {
			return nil, reject(http.StatusBadRequest, "provider %q is given twice", repeated)
		}
	}
	current, err := s.Get(ctx, ref)
	if err != nil {
		return nil, err
	}
	id := current.Identifier
	tx, err := s.DB.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)
	// The sandbox is locked before the agent, the order a sandbox delete takes.
	sandboxName, _, err := lockSandbox(ctx, tx, current.Sandbox.Identifier)
	if err != nil {
		return nil, err
	}
	var agentType, previous string
	err = tx.QueryRow(ctx, "SELECT type,coalesce(default_provider,'') FROM agents WHERE identifier=$1 FOR UPDATE", id).Scan(&agentType, &previous)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, reject(http.StatusNotFound, "agent not found")
	}
	if err != nil {
		return nil, err
	}
	rows, err := tx.Query(ctx, "SELECT provider_name FROM agent_providers WHERE agent_identifier=$1 ORDER BY position", id)
	if err != nil {
		return nil, err
	}
	held, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		return nil, err
	}
	for _, provider := range req.AddProviders {
		if slices.Contains(held, provider) {
			return nil, reject(http.StatusConflict, "the agent already has provider %q", provider)
		}
		if err := addProvider(ctx, tx, id, agentType, provider); err != nil {
			return nil, err
		}
		held = append(held, provider)
	}
	for _, provider := range req.RemoveProviders {
		if !slices.Contains(held, provider) {
			return nil, reject(http.StatusNotFound, "the agent does not have provider %q", provider)
		}
		if _, err := tx.Exec(ctx, "DELETE FROM agent_providers WHERE agent_identifier=$1 AND provider_name=$2", id, provider); err != nil {
			return nil, err
		}
	}
	next := nextDefault(held, previous, req.RemoveProviders)
	if req.DefaultProvider != "" {
		if !slices.Contains(held, req.DefaultProvider) || slices.Contains(req.RemoveProviders, req.DefaultProvider) {
			return nil, reject(http.StatusBadRequest, "default provider %q is not one of the agent's providers", req.DefaultProvider)
		}
		next = req.DefaultProvider
	}
	if _, err := tx.Exec(ctx, "UPDATE agents SET default_provider=nullif($2,'') WHERE identifier=$1", id, next); err != nil {
		return nil, err
	}
	changed := len(req.AddProviders) > 0 || len(req.RemoveProviders) > 0 || next != previous
	if changed {
		if err := markConfigured(ctx, tx, sandboxName); err != nil {
			return nil, err
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	return s.Get(ctx, id)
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
		agent, err := s.Create(r.Context(), req)
		respond(http.StatusCreated, "agent", agent, err)
	case ref != "" && r.Method == http.MethodGet:
		agent, err := s.Get(r.Context(), ref)
		respond(http.StatusOK, "agent", agent, err)
	case ref != "" && r.Method == http.MethodPatch:
		var req editRequest
		if err := decode(w, r, &req, "sandbox", "type", "identifier"); err != nil {
			writeError(w, err)
			return
		}
		agent, err := s.Edit(r.Context(), ref, req)
		respond(http.StatusOK, "agent", agent, err)
	default:
		write(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
	}
}
