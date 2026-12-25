package providers

// Test connection asks the real service whether a credential works, with
// read-only requests. Nothing is saved by a test of an unsaved credential, and
// a test of a stored one changes nothing but its own result.

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/ric03uec/clawrium/backend/kernel/apps/activity"
)

const (
	CheckValid   = "valid"
	CheckRefused = "refused"
	CheckUnknown = "could_not_test"
)

// Check is the last connection test of a provider's stored credential.
type Check struct {
	Status    string `json:"status"`
	Detail    string `json:"detail"`
	CheckedAt string `json:"checked_at"`
}

func CheckMigration() string {
	return `ALTER TABLE providers ADD COLUMN IF NOT EXISTS check_status text NOT NULL DEFAULT '', ADD COLUMN IF NOT EXISTS check_detail text NOT NULL DEFAULT '', ADD COLUMN IF NOT EXISTS checked_at timestamptz;`
}

// Check tests one provider and stores the result. A second test of the same
// provider is refused while one runs.
func (s *Service) Check(ctx context.Context, name string) (*Provider, error) {
	if _, running := s.checking.LoadOrStore(name, true); running {
		return nil, reject(http.StatusConflict, "a connection test of this provider is already running")
	}
	defer s.checking.Delete(name)
	current, err := s.Get(ctx, name)
	if err != nil {
		return nil, err
	}
	var changed time.Time
	var sealed []byte
	err = s.DB.QueryRow(ctx, "SELECT p.credential_changed_at,c.ciphertext FROM providers p JOIN provider_credentials c ON c.provider_name=p.name WHERE p.name=$1", name).Scan(&changed, &sealed)
	if err != nil {
		return nil, err
	}
	credential, err := s.Open(name, sealed)
	if err != nil {
		return nil, err
	}
	kind, err := lookup(current.Type)
	if err != nil {
		return nil, err
	}
	record := providerRecord(name, activity.Test)
	record.Status, record.OperationID = activity.Running, "check-"+rand.Text()
	if err := activity.In(ctx, s.DB, func(tx pgx.Tx) error { return activity.Write(ctx, tx, record) }); err != nil {
		return nil, err
	}
	status, detail := s.check(ctx, kind, string(credential), current.DefaultModel)
	result, reason := activity.Succeeded, ""
	if status != CheckValid {
		result, reason = activity.Failed, detail
	}
	// The result is kept even when the client has stopped waiting for it.
	finished := context.WithoutCancel(ctx)
	if err := activity.In(finished, s.DB, func(tx pgx.Tx) error {
		// A credential replaced while the test ran keeps no result from the old one.
		if _, err := tx.Exec(finished, "UPDATE providers SET check_status=$2,check_detail=$3,checked_at=now() WHERE name=$1 AND credential_changed_at=$4", name, status, detail, changed); err != nil {
			return err
		}
		return activity.Finish(finished, tx, record.OperationID, result, reason)
	}); err != nil {
		return nil, err
	}
	return s.Get(ctx, name)
}

// How long a fetched list may follow the same credential into a new provider.
const fetchedFor = 10 * time.Minute

// recentLists holds, in memory, the lists just fetched for credentials that are
// not saved, each under a keyed digest of its credential and never the
// credential. It is how adding in two steps fetches a list once.
type recentLists struct {
	sync.Mutex
	lists map[[sha256.Size]byte]fetched
}

type fetched struct {
	models []string
	at     time.Time
}

func (s *Service) digest(kind Type, credential string) (sum [sha256.Size]byte) {
	mac := hmac.New(sha256.New, s.key)
	for _, part := range []string{"provider-models", kind.Type, credential} {
		fmt.Fprintf(mac, "%d:%s", len(part), part)
	}
	mac.Sum(sum[:0])
	return sum
}

func (s *Service) fresh(list fetched) bool { return s.now().Sub(list.at) < fetchedFor }

func (s *Service) remember(sum [sha256.Size]byte, models []string) {
	s.recent.Lock()
	defer s.recent.Unlock()
	if s.recent.lists == nil {
		s.recent.lists = map[[sha256.Size]byte]fetched{}
	}
	for old, list := range s.recent.lists {
		if !s.fresh(list) || len(s.recent.lists) >= 100 {
			delete(s.recent.lists, old)
		}
	}
	s.recent.lists[sum] = fetched{models, s.now()}
}

func (s *Service) recall(sum [sha256.Size]byte) (fetched, bool) {
	s.recent.Lock()
	defer s.recent.Unlock()
	list, ok := s.recent.lists[sum]
	return list, ok && s.fresh(list)
}

func (s *Service) forget(sum [sha256.Size]byte) {
	s.recent.Lock()
	defer s.recent.Unlock()
	delete(s.recent.lists, sum)
}

// works is the sentence for an accepted credential.
func works(kind Type, models []string, defaultModel string) string {
	accepted := "The key works."
	if kind.Credential == credentialFile {
		accepted = "ChatGPT accepted the sign-in."
	}
	switch {
	case defaultModel == "":
		return accepted
	case slices.Contains(models, defaultModel):
		return fmt.Sprintf("%s The default model %s is available to it.", accepted, defaultModel)
	}
	return fmt.Sprintf("%s The default model %s is not in the list it returned. Choose another default model.", accepted, defaultModel)
}

type testRequest struct {
	Type       string `json:"type"`
	Credential string `json:"credential"`
	Model      string `json:"model"`
	// Name is that of the provider being added, so that a failed attempt to
	// add it can be recorded.
	Name string `json:"name"`
}

// Test asks the service about a credential that is not stored and, when it is
// accepted, returns the service's models for the operator to pick the default
// from. One test at a time runs for a session.
func (s *Service) Test(ctx context.Context, session string, req testRequest) (*Check, []string, error) {
	kind, err := lookup(req.Type)
	if err != nil {
		return nil, nil, err
	}
	credential, err := credentialForm(kind, req.Credential)
	if err != nil {
		return nil, nil, err
	}
	// Provider names cannot hold a slash, so this cannot collide with one.
	running := "session/" + session
	if _, busy := s.checking.LoadOrStore(running, true); busy {
		return nil, nil, reject(http.StatusConflict, "a connection test is already running")
	}
	defer s.checking.Delete(running)
	check := Check{Status: CheckValid}
	models, failed := s.models(ctx, kind, credential)
	if failed == nil {
		s.remember(s.digest(kind, credential), models)
		check.Detail = works(kind, models, req.Model)
	} else {
		models = []string{}
		check.Status, check.Detail = CheckUnknown, "the list of models could not be fetched: "+failed.why
		if failed.refused() {
			check.Status, check.Detail = CheckRefused, notAccepted(kind)+": "+failed.why
		}
	}
	if failed != nil {
		if err := s.recordFailedTest(ctx, strings.TrimSpace(req.Name), check.Detail); err != nil {
			return nil, nil, err
		}
	}
	check.CheckedAt = s.now().UTC().Format(time.RFC3339Nano)
	return &check, models, nil
}

// recordFailedTest records the failed attempt to add the named provider. A
// test that names no provider that could be added records nothing.
func (s *Service) recordFailedTest(ctx context.Context, name, reason string) error {
	if s.DB == nil || validName(name) != nil {
		return nil
	}
	var exists bool
	if err := s.DB.QueryRow(context.WithoutCancel(ctx), "SELECT EXISTS(SELECT 1 FROM providers WHERE name=$1)", name).Scan(&exists); err != nil || exists {
		return err
	}
	record := providerRecord(name, activity.Create)
	record.Status, record.Reason, record.Gone = activity.Failed, reason, true
	return s.recordFailure(record, nil)
}

// TestHandler serves POST /api/provider-tests for a signed-in session.
func (s *Service) TestHandler(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		write(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	cookie, err := r.Cookie("clawrium_session")
	if err != nil || cookie.Value == "" {
		write(w, http.StatusUnauthorized, map[string]string{"error": "authentication required"})
		return
	}
	var req testRequest
	// The decoder's error can quote the body, so it is never passed on.
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, maxRequest)).Decode(&req) != nil {
		write(w, http.StatusBadRequest, map[string]string{"error": "invalid provider request"})
		return
	}
	session := sha256.Sum256([]byte(cookie.Value))
	check, models, err := s.Test(r.Context(), string(session[:]), req)
	if err != nil {
		writeError(w, err)
		return
	}
	write(w, http.StatusOK, map[string]any{"check": check, "models": models})
}

// check is the result recorded for a stored credential.
func (s *Service) check(ctx context.Context, kind Type, credential, defaultModel string) (string, string) {
	models, failed := s.models(ctx, kind, credential)
	if failed == nil {
		return CheckValid, works(kind, models, defaultModel)
	}
	signIn := kind.Credential == credentialFile
	switch {
	case failed.signIn && failed.why == expiredSignIn:
		return CheckUnknown, "Could not test: the sign-in has expired on the server's copy; Codex renews it on the host."
	case failed.signIn:
		return CheckUnknown, "Could not test: the stored file has no ChatGPT sign-in. Run codex login, then replace the credential with ~/.codex/auth.json."
	case failed.code == http.StatusUnauthorized && signIn:
		return CheckRefused, "ChatGPT rejected the sign-in. Run codex login again, then replace the credential."
	case failed.code == http.StatusUnauthorized:
		return CheckRefused, "The service rejected the API key. Replace the credential."
	case failed.timedOut:
		return CheckUnknown, "Could not test: the service did not answer in time. Try again."
	case failed.code == http.StatusTooManyRequests:
		return CheckUnknown, "Could not test: the service is limiting requests (429). Try again later."
	case failed.code >= 500:
		return CheckUnknown, fmt.Sprintf("Could not test: the service had an error (%d). Try again later.", failed.code)
	case failed.code != 0:
		// Includes 403, which a restricted key or a blocked network also gets.
		return CheckUnknown, fmt.Sprintf("Could not test: the service did not allow the models request (%d). The credential may still work.", failed.code)
	}
	return CheckUnknown, "Could not test: " + failed.why + ". Try again."
}
