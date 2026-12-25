// Package providers owns the model-service providers. A provider is one
// credential for a model service and exists before any agent uses it. The
// credential is validated when it is added or replaced, stored encrypted in a
// record apart from the provider, and never returned, printed or logged. The
// default model is the only model setting held: it is picked from the list the
// service gives while the provider is added, and no list is stored. A new
// credential or default model acts on no host: it marks Configured every
// sandbox with an agent that has the provider, and the next sync applies it.
// Removing a provider destroys its record and credential; its agents keep it
// listed as removed.
package providers

import (
	"bytes"
	"cmp"
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/ric03uec/clawrium/backend/kernel/apps/activity"
	"maps"
	"net/http"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/ric03uec/clawrium/backend/kernel/apps/operations"
)

const (
	credentialFile = "file"
	credentialKey  = "api-key"

	// A Codex sign-in file is a few kilobytes and an API key far less.
	maxCredential = 64 << 10
	// JSON escaping can grow a credential several times over.
	maxRequest        = 8 * maxCredential
	validationTimeout = 15 * time.Second
	maxModelName      = 256

	codexChatGPT  = "codex-chatgpt"
	codexKey      = "codex-api-key"
	openRouterKey = "openrouter-api-key"
	claudeKey     = "claude-api-key"
)

type Type struct {
	Type       string `json:"type"`
	Label      string `json:"label"`
	Credential string `json:"credential"`
}

// Host is a host the sandbox of an agent is installed on.
type Host struct {
	Name        string `json:"name"`
	DisplayName string `json:"display_name"`
	// The warning the last run kept on this host, read to give each agent its own.
	Warning string `json:"warning,omitempty"`
}

// Unapplied is a host that may still hold the previous credential.
type Unapplied struct {
	Name        string `json:"name"`
	DisplayName string `json:"display_name"`
	Sandbox     string `json:"sandbox"`
}

// Agent is an agent that uses a provider, shown on the provider's detail.
type Agent struct {
	Name        string `json:"name"`
	Identifier  string `json:"identifier"`
	Sandbox     string `json:"sandbox"`
	State       string `json:"state"`
	StateReason string `json:"state_reason"`
	Type        string `json:"type"`
	Warning     string `json:"warning,omitempty"`
	Hosts       []Host `json:"hosts"`
}

// Provider is the public record. It deliberately has no credential field.
type Provider struct {
	Name                string            `json:"name"`
	Type                string            `json:"type"`
	Description         string            `json:"description"`
	Labels              map[string]string `json:"labels"`
	DefaultModel        string            `json:"default_model"`
	CreatedAt           string            `json:"created_at"`
	CredentialChangedAt string            `json:"credential_changed_at"`
	Agents              []Agent           `json:"agents"`
	// NotApplied is the hosts that have had no successful run since the
	// credential was last replaced.
	NotApplied []Unapplied `json:"not_applied"`
	// Check is absent until the stored credential has been tested.
	Check *Check `json:"check,omitempty"`
}

type createRequest struct {
	Name        string            `json:"name"`
	Type        string            `json:"type"`
	Credential  string            `json:"credential"`
	Model       string            `json:"model"`
	Description string            `json:"description"`
	Labels      map[string]string `json:"labels"`
}

// editRequest changes a provider; what is absent stays as it is. The name and
// the type are fixed. Labels are replaced as a whole, and {} removes them.
type editRequest struct {
	Credential  *string           `json:"credential"`
	Model       *string           `json:"model"`
	Description *string           `json:"description"`
	Labels      map[string]string `json:"labels"`
}

// deleteRequest is what the operator was shown and confirmed: the agents that
// use the provider and the hosts their sandboxes are installed on.
type deleteRequest struct {
	ConfirmName string   `json:"confirm_name"`
	Agents      []string `json:"agents"`
	Hosts       []string `json:"hosts"`
}

// SyncNeeded is a host a sandbox must be synced on to get a change.
type SyncNeeded struct {
	Host    string `json:"host"`
	Command string `json:"command"`
}

// Change is a provider as an edit left it.
type Change struct {
	Provider  Provider
	NeedsSync []SyncNeeded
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

// Types returns the supported provider types.
func Types() []Type {
	return []Type{
		{codexChatGPT, "Codex (ChatGPT sign-in)", credentialFile},
		{codexKey, "Codex (API key)", credentialKey},
		{openRouterKey, "OpenRouter (API key)", credentialKey},
		{claudeKey, "Claude (API key)", credentialKey},
	}
}

func lookup(name string) (Type, error) {
	var supported []string
	for _, kind := range Types() {
		if kind.Type == name {
			return kind, nil
		}
		supported = append(supported, kind.Type)
	}
	return Type{}, reject(http.StatusBadRequest, "unsupported provider type %q; supported types: %s", name, strings.Join(supported, ", "))
}

type Service struct {
	DB *pgxpool.Pool
	// Client reaches the model service. Tests replace it with the stand-in's.
	Client       *http.Client
	CheckTimeout time.Duration
	key          []byte
	checking     sync.Map
	recent       recentLists
	now          func() time.Time
}

func New(db *pgxpool.Pool, installationKey []byte) (*Service, error) {
	if len(installationKey) != 32 {
		return nil, errors.New("provider encryption key is invalid")
	}
	// A test cut short with the server has no other result.
	if db != nil {
		if _, err := db.Exec(context.Background(), "UPDATE activity SET status='interrupted',reason='workflow interrupted by kernel restart' WHERE kind='provider' AND status='running'"); err != nil {
			return nil, err
		}
	}
	return &Service{DB: db, key: slices.Clone(installationKey), now: time.Now, CheckTimeout: validationTimeout, Client: &http.Client{
		Timeout: validationTimeout,
		// A redirect must never carry the key somewhere else.
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}}, nil
}

func Migration() string {
	return `
CREATE TABLE IF NOT EXISTS providers (
 name text PRIMARY KEY,
 type text NOT NULL,
 description text NOT NULL DEFAULT '',
 labels jsonb NOT NULL DEFAULT '{}'::jsonb,
 default_model text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 credential_changed_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS provider_credentials (
 provider_name text PRIMARY KEY REFERENCES providers(name) ON UPDATE CASCADE ON DELETE CASCADE,
 ciphertext bytea NOT NULL
);
`
}

func (s *Service) gcm() (cipher.AEAD, error) {
	block, err := aes.NewCipher(s.key)
	if err != nil {
		return nil, err
	}
	return cipher.NewGCM(block)
}

// seal binds the ciphertext to its provider, so a stored credential cannot be
// moved to another one.
func (s *Service) seal(name string, plaintext []byte) ([]byte, error) {
	gcm, err := s.gcm()
	if err != nil {
		return nil, err
	}
	nonce := make([]byte, gcm.NonceSize())
	if _, err := rand.Read(nonce); err != nil {
		return nil, err
	}
	return gcm.Seal(nonce, nonce, plaintext, []byte(name)), nil
}

// Credential returns the stored credential for delivery to a host. No HTTP
// route calls it.
func (s *Service) Credential(ctx context.Context, name string) ([]byte, error) {
	var sealed []byte
	if err := s.DB.QueryRow(ctx, "SELECT ciphertext FROM provider_credentials WHERE provider_name=$1", name).Scan(&sealed); err != nil {
		return nil, err
	}
	return s.Open(name, sealed)
}

// Open reads a stored credential that the caller has already selected.
func (s *Service) Open(name string, sealed []byte) ([]byte, error) {
	gcm, err := s.gcm()
	if err != nil {
		return nil, err
	}
	if len(sealed) < gcm.NonceSize() {
		return nil, errors.New("provider ciphertext is invalid")
	}
	return gcm.Open(nil, sealed[:gcm.NonceSize()], sealed[gcm.NonceSize():], []byte(name))
}

// Names are used as one segment of an address on every surface.
func validName(name string) error {
	switch {
	case name == "" || len(name) > 120:
		return reject(http.StatusBadRequest, "provider name is required and must be at most 120 characters")
	case strings.Contains(name, "/") || strings.ContainsFunc(name, unicode.IsControl) || name == "." || name == "..":
		return reject(http.StatusBadRequest, "provider name must not contain / or control characters, or be . or ..")
	case name == "new":
		return reject(http.StatusBadRequest, `"new" is reserved and cannot be a provider name`)
	}
	return nil
}

// validModel is a default model as a service could name it.
func validModel(model string) error {
	switch {
	case model == "":
		return reject(http.StatusBadRequest, "a provider must have a default model; it cannot be left out or cleared")
	case len(model) > maxModelName || strings.ContainsFunc(model, unicode.IsControl) || strings.TrimSpace(model) != model:
		return reject(http.StatusBadRequest, "the default model must be a model's name of at most %d characters", maxModelName)
	}
	return nil
}

func validLabels(labels map[string]string) error {
	for k, v := range labels {
		if strings.TrimSpace(k) == "" || strings.TrimSpace(v) == "" {
			return reject(http.StatusBadRequest, "provider labels must have non-empty keys and values")
		}
	}
	return nil
}

// validCredential checks a replacement credential and returns what is stored.
// An API key is checked with one request; a sign-in file is considered valid as
// uploaded and is stored byte for byte.
func (s *Service) validCredential(ctx context.Context, kind Type, credential string) (string, error) {
	stored, err := credentialForm(kind, credential)
	if err != nil || kind.Credential == credentialFile {
		return stored, err
	}
	if failed := s.checkKeyRequest(ctx, kind.Type, stored); failed != nil {
		status := http.StatusUnprocessableEntity
		if failed.code == 0 {
			status = http.StatusBadGateway
		}
		return "", reject(status, "%s and nothing was saved: %s", notAccepted(kind), failed.why)
	}
	return stored, nil
}

func notAccepted(kind Type) string {
	if kind.Credential == credentialFile {
		return "the ChatGPT sign-in was not accepted"
	}
	return "the API key was not accepted"
}

// credentialForm checks a credential's form and returns what would be stored.
func credentialForm(kind Type, credential string) (string, error) {
	if len(credential) > maxCredential {
		return "", reject(http.StatusBadRequest, "the credential is larger than %d bytes", maxCredential)
	}
	if kind.Credential == credentialFile {
		if credential == "" {
			return "", reject(http.StatusBadRequest, "the sign-in file is required and must not be empty")
		}
		return credential, nil
	}
	key := strings.TrimSpace(credential)
	if key == "" {
		return "", reject(http.StatusBadRequest, "the API key is required")
	}
	if strings.ContainsFunc(key, func(r rune) bool { return r <= ' ' || r > '~' }) {
		return "", reject(http.StatusBadRequest, "the API key must be one line without spaces")
	}
	return key, nil
}

// providerRecord is the activity record of something done to a provider, whose
// name is its reference.
func providerRecord(name, action string) activity.Record {
	return activity.Record{Kind: activity.Provider, Object: name, Name: name, Action: action}
}

// recordFailure saves the record of an attempt that changed nothing, and
// returns why it failed. The caller's context may already have ended.
func (s *Service) recordFailure(record activity.Record, cause error) error {
	ctx := context.Background()
	if err := activity.In(ctx, s.DB, func(tx pgx.Tx) error { return activity.Write(ctx, tx, record) }); err != nil {
		return errors.Join(cause, err)
	}
	return cause
}

// recordFailedAdd records a provider that was never added, which has no page.
func (s *Service) recordFailedAdd(name string, cause error) error {
	record := providerRecord(name, activity.Create)
	record.Status, record.Reason, record.Gone = activity.Failed, cause.Error(), true
	return s.recordFailure(record, cause)
}

func (s *Service) Create(ctx context.Context, req createRequest) (*Provider, error) {
	kind, err := lookup(req.Type)
	if err != nil {
		return nil, err
	}
	name := strings.TrimSpace(req.Name)
	if err := validName(name); err != nil {
		return nil, err
	}
	if err := validLabels(req.Labels); err != nil {
		return nil, err
	}
	model := req.Model
	if err := validModel(model); err != nil {
		return nil, err
	}
	duplicate := reject(http.StatusConflict, "a provider named %q already exists", name)
	var exists bool
	if err := s.DB.QueryRow(ctx, "SELECT EXISTS(SELECT 1 FROM providers WHERE name=$1)", name).Scan(&exists); err != nil {
		return nil, err
	}
	if exists {
		return nil, duplicate
	}
	credential, err := credentialForm(kind, req.Credential)
	if err != nil {
		return nil, err
	}
	// The list the operator just picked from, or else the one fetch it takes.
	digest := s.digest(kind, credential)
	list, ok := s.recall(digest)
	if !ok {
		models, failed := s.models(ctx, kind, credential)
		switch {
		case failed == nil:
			list = fetched{models, s.now()}
		case failed.refused():
			return nil, s.recordFailedAdd(name, reject(http.StatusUnprocessableEntity, "%s and nothing was saved: %s", notAccepted(kind), failed.why))
		default:
			return nil, s.recordFailedAdd(name, reject(http.StatusBadGateway, "the list of models could not be fetched and nothing was saved: %s", failed.why))
		}
	}
	if !slices.Contains(list.models, model) {
		// Kept, so that picking again does not fetch again.
		s.remember(digest, list.models)
		return nil, reject(http.StatusBadRequest, "the service does not list model %q for this credential; nothing was saved", model)
	}
	sealed, err := s.seal(name, []byte(credential))
	if err != nil {
		return nil, err
	}
	labels := req.Labels
	if labels == nil {
		labels = map[string]string{}
	}
	encodedLabels, err := json.Marshal(labels)
	if err != nil {
		return nil, err
	}
	tx, err := s.DB.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)
	if _, err := tx.Exec(ctx, "INSERT INTO providers(name,type,description,labels,default_model) VALUES($1,$2,$3,$4,$5)", name, kind.Type, req.Description, encodedLabels, model); err != nil {
		var pg *pgconn.PgError
		if errors.As(err, &pg) && pg.Code == "23505" {
			return nil, duplicate
		}
		return nil, err
	}
	if _, err := tx.Exec(ctx, "INSERT INTO provider_credentials(provider_name,ciphertext) VALUES($1,$2)", name, sealed); err != nil {
		return nil, err
	}
	// Fetching the list showed the service accepts this credential.
	if _, err := tx.Exec(ctx, "UPDATE providers SET check_status=$2,check_detail=$3,checked_at=$4 WHERE name=$1", name, CheckValid, works(kind, list.models, model), list.at); err != nil {
		return nil, err
	}
	if err := activity.Write(ctx, tx, providerRecord(name, activity.Create)); err != nil {
		return nil, err
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	s.forget(digest)
	return s.Get(ctx, name)
}

// Edit changes a provider, all or nothing. A replacement credential is
// validated first, so a refused one leaves the previous credential in use.
func (s *Service) Edit(ctx context.Context, name string, req editRequest) (*Change, error) {
	if req.Credential == nil && req.Model == nil && req.Description == nil && req.Labels == nil {
		return nil, reject(http.StatusBadRequest, "provider edit requires at least one change")
	}
	if err := validLabels(req.Labels); err != nil {
		return nil, err
	}
	current, err := s.Get(ctx, name)
	if err != nil {
		return nil, err
	}
	kind, err := lookup(current.Type)
	if err != nil {
		return nil, err
	}
	if req.Model != nil {
		if err := validModel(*req.Model); err != nil {
			return nil, err
		}
	}
	var sealed []byte
	if req.Credential != nil {
		// Validated outside the transaction: it can wait for the model service.
		credential, err := s.validCredential(ctx, kind, *req.Credential)
		var refused rejection
		if errors.As(err, &refused) {
			err := reject(refused.status, "%s; the previous credential stays in use", refused.reason)
			// Only a request to the service is a failed attempt; a credential
			// of the wrong form changed nothing and is just refused.
			if refused.status == http.StatusUnprocessableEntity || refused.status == http.StatusBadGateway {
				record := providerRecord(name, activity.Edit)
				record.Summary, record.Status, record.Reason = "Credential replaced", activity.Failed, err.Error()
				return nil, s.recordFailure(record, err)
			}
			return nil, err
		}
		if err != nil {
			return nil, err
		}
		if sealed, err = s.seal(name, []byte(credential)); err != nil {
			return nil, err
		}
	}
	tx, err := s.DB.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)
	// An agent being given this provider waits here, then marks its own
	// sandbox; one already given it is seen below.
	var model, description string
	var held []byte
	err = tx.QueryRow(ctx, "SELECT default_model,description,labels FROM providers WHERE name=$1 FOR NO KEY UPDATE", name).Scan(&model, &description, &held)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, reject(http.StatusNotFound, "provider not found")
	}
	if err != nil {
		return nil, err
	}
	onHosts := sealed != nil
	var changes []string
	if sealed != nil {
		changes = append(changes, "Credential replaced")
	}
	if req.Model != nil && *req.Model != model {
		onHosts = true
		changes = append(changes, "Default model changed")
		if _, err := tx.Exec(ctx, "UPDATE providers SET default_model=$2 WHERE name=$1", name, *req.Model); err != nil {
			return nil, err
		}
	}
	if sealed != nil {
		if _, err := tx.Exec(ctx, "UPDATE provider_credentials SET ciphertext=$2 WHERE provider_name=$1", name, sealed); err != nil {
			return nil, err
		}
		if _, err := tx.Exec(ctx, "UPDATE providers SET credential_changed_at=now(),check_status='',check_detail='',checked_at=NULL WHERE name=$1", name); err != nil {
			return nil, err
		}
	}
	if req.Description != nil {
		if *req.Description != description {
			changes = append(changes, "Description changed")
		}
		if _, err := tx.Exec(ctx, "UPDATE providers SET description=$2 WHERE name=$1", name, *req.Description); err != nil {
			return nil, err
		}
	}
	if req.Labels != nil {
		labels, err := json.Marshal(req.Labels)
		if err != nil {
			return nil, err
		}
		var before map[string]string
		if err := json.Unmarshal(held, &before); err != nil {
			return nil, err
		}
		if !maps.Equal(before, req.Labels) {
			changes = append(changes, "Labels changed")
		}
		if _, err := tx.Exec(ctx, "UPDATE providers SET labels=$2 WHERE name=$1", name, labels); err != nil {
			return nil, err
		}
	}
	needed := []SyncNeeded{}
	if onHosts {
		agents, err := using(ctx, tx, name)
		if err != nil {
			return nil, err
		}
		if needed, err = markConfigured(ctx, tx, agents); err != nil {
			return nil, err
		}
	}
	if len(changes) > 0 {
		record := providerRecord(name, activity.Edit)
		record.Summary = activity.Changes(changes)
		if err := activity.Write(ctx, tx, record); err != nil {
			return nil, err
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	p, err := s.Get(ctx, name)
	if err != nil {
		return nil, err
	}
	return &Change{*p, needed}, nil
}

// scope is what a removal reaches, in a fixed order.
func scope(agents []Agent) (identifiers, hosts []string) {
	for _, a := range agents {
		identifiers = append(identifiers, a.Identifier)
		for _, h := range a.Hosts {
			hosts = append(hosts, h.Name)
		}
	}
	slices.Sort(identifiers)
	slices.Sort(hosts)
	return identifiers, slices.Compact(hosts)
}

// Delete removes a provider and its credential, and returns it as it last was,
// with its agents as the removal leaves them. The request repeats what the
// operator was shown; if that has changed since, nothing is removed.
func (s *Service) Delete(ctx context.Context, name string, req deleteRequest) (*Change, error) {
	tx, err := s.DB.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)
	// An agent being given this provider waits here and then does not find it.
	var locked string
	err = tx.QueryRow(ctx, "SELECT name FROM providers WHERE name=$1 FOR UPDATE", name).Scan(&locked)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, reject(http.StatusNotFound, "provider not found")
	}
	if err != nil {
		return nil, err
	}
	if req.ConfirmName != name {
		return nil, reject(http.StatusConflict, "provider delete confirmation must match the provider name %q", name)
	}
	current, err := get(ctx, tx, name)
	if err != nil {
		return nil, err
	}
	identifiers, hosts := scope(current.Agents)
	slices.Sort(req.Agents)
	slices.Sort(req.Hosts)
	if !slices.Equal(identifiers, req.Agents) || !slices.Equal(hosts, slices.Compact(req.Hosts)) {
		return nil, reject(http.StatusConflict, "what uses the provider changed; confirm the current agents: %s; hosts: %s",
			cmp.Or(strings.Join(identifiers, ", "), "none"), cmp.Or(strings.Join(hosts, ", "), "none"))
	}
	// Agents before hosts, the order an agent change takes.
	if _, err := tx.Exec(ctx, "UPDATE agent_providers SET removed_type=$2 WHERE provider_name=$1 AND removed_type IS NULL", name, current.Type); err != nil {
		return nil, err
	}
	needed, err := markConfigured(ctx, tx, identifiers)
	if err != nil {
		return nil, err
	}
	for i := range current.Agents {
		a := &current.Agents[i]
		if err := tx.QueryRow(ctx, "SELECT state,state_reason FROM agent_records WHERE identifier=$1", a.Identifier).Scan(&a.State, &a.StateReason); err != nil {
			return nil, err
		}
	}
	if _, err := tx.Exec(ctx, "DELETE FROM providers WHERE name=$1", name); err != nil {
		return nil, err
	}
	if err := activity.Write(ctx, tx, providerRecord(name, activity.Delete)); err != nil {
		return nil, err
	}
	if err := activity.Forget(ctx, tx, activity.Provider, name); err != nil {
		return nil, err
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	return &Change{*current, needed}, nil
}

// using is the identifiers of the agents that have the provider.
func using(ctx context.Context, tx pgx.Tx, provider string) ([]string, error) {
	rows, err := tx.Query(ctx, "SELECT agent_identifier FROM agent_providers WHERE provider_name=$1 AND removed_type IS NULL", provider)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowTo[string])
}

// markConfigured marks, where it was Installed, every sandbox that holds one of
// the agents, and returns every host of those sandboxes that now needs a sync.
func markConfigured(ctx context.Context, tx pgx.Tx, agents []string) ([]SyncNeeded, error) {
	const holding = `(SELECT sandbox_identifier FROM agents WHERE identifier=ANY($1))`
	if _, err := tx.Exec(ctx, "UPDATE sandbox_hosts h SET state='configured', reason='' FROM sandboxes s WHERE s.name=h.sandbox_name AND s.identifier IN "+holding+" AND h.state='installed'", agents); err != nil {
		return nil, err
	}
	rows, err := tx.Query(ctx, `SELECT s.identifier, h.host_name FROM sandbox_hosts h JOIN sandboxes s ON s.name=h.sandbox_name
	 WHERE h.state='configured' AND s.identifier IN `+holding+` ORDER BY 1,2`, agents)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (SyncNeeded, error) {
		var sandbox, host string
		err := row.Scan(&sandbox, &host)
		return SyncNeeded{host, "clawctl sandbox sync " + sandbox + " --host " + host}, err
	})
}

const projection = `SELECT name,type,description,labels,default_model,created_at,credential_changed_at,
 COALESCE((SELECT jsonb_agg(jsonb_build_object('name',r.name,'identifier',r.identifier,'sandbox',r.sandbox_name,'state',r.state,'state_reason',r.state_reason,'type',r.type,'hosts',
     (SELECT coalesce(jsonb_agg(jsonb_build_object('name',h.host_name,'display_name',coalesce(nullif(m.name,''),h.host_name),'warning',h.warning) ORDER BY h.host_name), '[]'::jsonb)
       FROM sandbox_hosts h JOIN hosts m ON m.id=h.host_name WHERE h.sandbox_name=r.sandbox_name)) ORDER BY r.name)
   FROM agent_providers x JOIN agent_records r ON r.identifier=x.agent_identifier WHERE x.provider_name=providers.name AND x.removed_type IS NULL), '[]'::jsonb)
 ,check_status,check_detail,checked_at,
 COALESCE((SELECT jsonb_agg(jsonb_build_object('name',h.host_name,'display_name',coalesce(nullif(m.name,''),h.host_name),'sandbox',h.sandbox_name) ORDER BY h.sandbox_name,h.host_name)
   FROM sandbox_hosts h JOIN hosts m ON m.id=h.host_name
   WHERE providers.credential_changed_at > providers.created_at
     AND h.sandbox_name IN (SELECT r.sandbox_name FROM agent_providers x JOIN agent_records r ON r.identifier=x.agent_identifier WHERE x.provider_name=providers.name AND x.removed_type IS NULL)
     AND EXISTS (SELECT 1 FROM sandbox_operations o WHERE o.sandbox_name=h.sandbox_name AND o.host_name=h.host_name AND o.operation_type IN ('install','sync') AND o.started_at < providers.credential_changed_at)
     AND NOT EXISTS (SELECT 1 FROM sandbox_operations o WHERE o.sandbox_name=h.sandbox_name AND o.host_name=h.host_name AND o.operation_type IN ('install','sync') AND o.status='succeeded' AND o.started_at >= providers.credential_changed_at)
 ), '[]'::jsonb)
 FROM providers`

func scan(row pgx.CollectableRow) (Provider, error) {
	var p Provider
	var labels, agents, unapplied []byte
	var created, changed time.Time
	var status, detail string
	var checked *time.Time
	if err := row.Scan(&p.Name, &p.Type, &p.Description, &labels, &p.DefaultModel, &created, &changed, &agents, &status, &detail, &checked, &unapplied); err != nil {
		return p, err
	}
	if checked != nil {
		p.Check = &Check{status, detail, checked.UTC().Format(time.RFC3339Nano)}
	}
	if err := json.Unmarshal(labels, &p.Labels); err != nil {
		return p, err
	}
	p.CreatedAt = created.UTC().Format(time.RFC3339Nano)
	p.CredentialChangedAt = changed.UTC().Format(time.RFC3339Nano)
	if err := json.Unmarshal(unapplied, &p.NotApplied); err != nil {
		return p, err
	}
	if err := json.Unmarshal(agents, &p.Agents); err != nil {
		return p, err
	}
	for i := range p.Agents {
		a := &p.Agents[i]
		for _, host := range a.Hosts {
			if warning := operations.AgentWarning(host.Warning, a.Name); warning != "" {
				a.Warning = warning
				break
			}
		}
	}
	return p, nil
}

func (s *Service) Get(ctx context.Context, name string) (*Provider, error) {
	return get(ctx, s.DB, name)
}

type queryer interface {
	Query(context.Context, string, ...any) (pgx.Rows, error)
}

func get(ctx context.Context, q queryer, name string) (*Provider, error) {
	rows, err := q.Query(ctx, projection+" WHERE name=$1", name)
	if err != nil {
		return nil, err
	}
	p, err := pgx.CollectExactlyOneRow(rows, scan)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, reject(http.StatusNotFound, "provider not found")
	}
	if err != nil {
		return nil, err
	}
	return &p, nil
}

func (s *Service) List(ctx context.Context) ([]Provider, error) {
	rows, err := s.DB.Query(ctx, projection+" ORDER BY created_at,name")
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, scan)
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
		r = rejection{http.StatusInternalServerError, "the provider request could not be completed"}
	}
	write(w, r.status, map[string]string{"error": r.reason})
}

// decodeEdit refuses fields it does not know, naming the two that can never
// change. The decoder's error can quote the body, so it is never passed on.
func decodeEdit(w http.ResponseWriter, r *http.Request) (editRequest, error) {
	var req editRequest
	invalid := reject(http.StatusBadRequest, "invalid provider request")
	var raw map[string]json.RawMessage
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, maxRequest)).Decode(&raw) != nil {
		return req, invalid
	}
	if _, ok := raw["name"]; ok {
		return req, reject(http.StatusBadRequest, "a provider's name cannot be changed")
	}
	if _, ok := raw["type"]; ok {
		return req, reject(http.StatusBadRequest, "a provider's type cannot be changed; another way of authenticating is another provider")
	}
	body, err := json.Marshal(raw)
	if err != nil {
		return req, err
	}
	decoder := json.NewDecoder(bytes.NewReader(body))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&req) != nil {
		return req, invalid
	}
	return req, nil
}

// TypesHandler serves the supported provider types.
func TypesHandler(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		write(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	write(w, http.StatusOK, map[string]any{"provider_types": Types()})
}

// Handler serves /api/providers and /api/providers/{name}.
func (s *Service) Handler(w http.ResponseWriter, r *http.Request) {
	name := strings.TrimPrefix(strings.TrimPrefix(r.URL.Path, "/api/providers"), "/")
	switch {
	case strings.HasSuffix(name, "/check") && strings.Count(name, "/") == 1 && r.Method == http.MethodPost:
		p, err := s.Check(r.Context(), strings.TrimSuffix(name, "/check"))
		if err != nil {
			writeError(w, err)
			return
		}
		write(w, http.StatusOK, map[string]any{"provider": p})
	case strings.Contains(name, "/"):
		write(w, http.StatusNotFound, map[string]string{"error": "not found"})
	case name == "" && r.Method == http.MethodGet:
		list, err := s.List(r.Context())
		if err != nil {
			writeError(w, err)
			return
		}
		write(w, http.StatusOK, map[string]any{"providers": list})
	case name == "" && r.Method == http.MethodPost:
		var req createRequest
		// The decoder's error can quote the body, so it is never passed on.
		if json.NewDecoder(http.MaxBytesReader(w, r.Body, maxRequest)).Decode(&req) != nil {
			write(w, http.StatusBadRequest, map[string]string{"error": "invalid provider request"})
			return
		}
		p, err := s.Create(r.Context(), req)
		if err != nil {
			writeError(w, err)
			return
		}
		write(w, http.StatusCreated, map[string]any{"provider": p})
	case name != "" && r.Method == http.MethodGet:
		p, err := s.Get(r.Context(), name)
		if err != nil {
			writeError(w, err)
			return
		}
		write(w, http.StatusOK, map[string]any{"provider": p})
	case name != "" && r.Method == http.MethodPatch:
		req, err := decodeEdit(w, r)
		if err != nil {
			writeError(w, err)
			return
		}
		change, err := s.Edit(r.Context(), name, req)
		if err != nil {
			writeError(w, err)
			return
		}
		write(w, http.StatusOK, map[string]any{"provider": change.Provider, "needs_sync": change.NeedsSync})
	case name != "" && r.Method == http.MethodDelete:
		var req deleteRequest
		decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxRequest))
		decoder.DisallowUnknownFields()
		if decoder.Decode(&req) != nil {
			write(w, http.StatusBadRequest, map[string]string{"error": "invalid provider request"})
			return
		}
		change, err := s.Delete(r.Context(), name, req)
		if err != nil {
			writeError(w, err)
			return
		}
		write(w, http.StatusOK, map[string]any{"deleted": true, "provider": change.Provider, "needs_sync": change.NeedsSync})
	default:
		write(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
	}
}
