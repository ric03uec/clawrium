package providers

// Test connection asks the real service whether the stored credential works,
// with one read-only models request. It never uses a ChatGPT refresh token or
// rewrites the sign-in file: refresh tokens are replaced on use, so a refresh
// here could sign out the person's own Codex and the installed hosts. Nothing
// the service returns is shown, stored or logged, and a result changes nothing
// but itself.

import (
	"cmp"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync"
	"time"
)

const (
	CheckValid   = "valid"
	CheckRefused = "refused"
	CheckUnknown = "could_not_test"

	// The request Codex makes for a ChatGPT sign-in, at the version agents run.
	codexModelsURL = "https://chatgpt.com/backend-api/codex/models"
	codexVersion   = "0.180.0"

	expiredSignIn = "Could not test: the sign-in has expired on the server's copy; Codex renews it on the host."

	// Far more than a models list needs.
	maxModelsResponse = 4 << 20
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
	var status, detail string
	if kind.Credential == credentialFile {
		status, detail = s.checkSignIn(ctx, credential)
	} else {
		status, detail = s.checkKey(ctx, string(credential), current.DefaultModel)
	}
	// A credential replaced while the test ran keeps no result from the old one.
	if _, err := s.DB.Exec(ctx, "UPDATE providers SET check_status=$2,check_detail=$3,checked_at=now() WHERE name=$1 AND credential_changed_at=$4", name, status, detail, changed); err != nil {
		return nil, err
	}
	return s.Get(ctx, name)
}

// How long a form's test result may follow the credential into a new provider.
const testedFor = 10 * time.Minute

// recentTests remembers results of tested, unsaved credentials in memory. It
// holds a keyed digest of each credential, never the credential.
type recentTests struct {
	sync.Mutex
	results map[[sha256.Size]byte]Check
}

func (s *Service) digest(kind Type, model, credential string) (sum [sha256.Size]byte) {
	mac := hmac.New(sha256.New, s.key)
	for _, part := range []string{"provider-test", kind.Type, model, credential} {
		fmt.Fprintf(mac, "%d:%s", len(part), part)
	}
	mac.Sum(sum[:0])
	return sum
}

func (s *Service) fresh(check Check) bool {
	at, err := time.Parse(time.RFC3339Nano, check.CheckedAt)
	return err == nil && s.now().Sub(at) < testedFor
}

func (s *Service) remember(sum [sha256.Size]byte, check Check) {
	s.tested.Lock()
	defer s.tested.Unlock()
	if s.tested.results == nil {
		s.tested.results = map[[sha256.Size]byte]Check{}
	}
	for old, result := range s.tested.results {
		if !s.fresh(result) || len(s.tested.results) >= 100 {
			delete(s.tested.results, old)
		}
	}
	s.tested.results[sum] = check
}

func (s *Service) recall(kind Type, model, credential string) (Check, bool) {
	s.tested.Lock()
	defer s.tested.Unlock()
	check, ok := s.tested.results[s.digest(kind, model, credential)]
	return check, ok && s.fresh(check)
}

// The result as the add form words it; a saved provider keeps the original.
var unsavedWords = strings.NewReplacer(
	"Run codex login again, then replace the credential.", "Upload a new sign-in file.",
	"Replace the credential.", "Enter a different key.",
	"then replace the credential with", "then upload",
	"the stored file", "the file",
	"the stored credential", "this credential",
)

type testRequest struct {
	Type       string `json:"type"`
	Credential string `json:"credential"`
	Model      string `json:"model"`
}

// Test asks the service about a credential that is not stored. One test at a
// time runs for a session.
func (s *Service) Test(ctx context.Context, session string, req testRequest) (*Check, error) {
	kind, err := lookup(req.Type)
	if err != nil {
		return nil, err
	}
	model := cmp.Or(req.Model, kind.DefaultModel)
	if err := offers(kind, model); err != nil {
		return nil, err
	}
	credential, err := credentialForm(kind, req.Credential)
	if err != nil {
		return nil, err
	}
	// Provider names cannot hold a slash, so this cannot collide with one.
	running := "session/" + session
	if _, busy := s.checking.LoadOrStore(running, true); busy {
		return nil, reject(http.StatusConflict, "a connection test is already running")
	}
	defer s.checking.Delete(running)
	var check Check
	if kind.Credential == credentialFile {
		check.Status, check.Detail = s.checkSignIn(ctx, []byte(credential))
	} else {
		check.Status, check.Detail = s.checkKey(ctx, credential, model)
	}
	check.CheckedAt = s.now().UTC().Format(time.RFC3339Nano)
	s.remember(s.digest(kind, model, credential), check)
	// Nothing is saved yet, so there is nothing to replace.
	check.Detail = unsavedWords.Replace(check.Detail)
	return &check, nil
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
	check, err := s.Test(r.Context(), string(session[:]), req)
	if err != nil {
		writeError(w, err)
		return
	}
	write(w, http.StatusOK, map[string]any{"check": check})
}

func (s *Service) checkKey(ctx context.Context, key, defaultModel string) (string, string) {
	body, status, detail := s.listModels(ctx, validationURL, http.Header{"Authorization": {"Bearer " + key}},
		"The service rejected the API key. Replace the credential.")
	if status != "" {
		return status, detail
	}
	var list struct {
		Data []struct {
			ID string `json:"id"`
		} `json:"data"`
	}
	if json.Unmarshal(body, &list) != nil || list.Data == nil {
		return CheckUnknown, "Could not test: the service's answer was not a models list. Try again."
	}
	for _, model := range list.Data {
		if model.ID == defaultModel {
			return CheckValid, fmt.Sprintf("The key works. The default model %s is available to it.", defaultModel)
		}
	}
	return CheckValid, fmt.Sprintf("The key works, but the default model %s is not in the list it returned. Choose another default model.", defaultModel)
}

type signIn struct {
	Tokens struct {
		IDToken     string `json:"id_token"`
		AccessToken string `json:"access_token"`
		AccountID   string `json:"account_id"`
	} `json:"tokens"`
}

type tokenClaims struct {
	Expiry int64 `json:"exp"`
	Auth   struct {
		AccountID string `json:"chatgpt_account_id"`
		Fedramp   bool   `json:"chatgpt_account_is_fedramp"`
	} `json:"https://api.openai.com/auth"`
}

// claims reads a token's own statements. They are not verified: the service
// does that, and these only say what to send and whether sending is worthwhile.
func claims(token string) (c tokenClaims) {
	if parts := strings.Split(token, "."); len(parts) == 3 {
		if payload, err := base64.RawURLEncoding.DecodeString(strings.TrimRight(parts[1], "=")); err == nil {
			_ = json.Unmarshal(payload, &c)
		}
	}
	return c
}

func (s *Service) checkSignIn(ctx context.Context, file []byte) (string, string) {
	var stored signIn
	if json.Unmarshal(file, &stored) != nil || stored.Tokens.AccessToken == "" {
		return CheckUnknown, "Could not test: the stored file has no ChatGPT sign-in. Run codex login, then replace the credential with ~/.codex/auth.json."
	}
	access, identity := claims(stored.Tokens.AccessToken), claims(stored.Tokens.IDToken)
	if access.Expiry != 0 && !s.now().Before(time.Unix(access.Expiry, 0)) {
		return CheckUnknown, expiredSignIn
	}
	header := http.Header{
		"Authorization": {"Bearer " + stored.Tokens.AccessToken},
		"Originator":    {"codex_cli_rs"},
		"User-Agent":    {"codex_cli_rs/" + codexVersion},
		"Version":       {codexVersion},
	}
	account := stored.Tokens.AccountID
	if account == "" {
		account = identity.Auth.AccountID
	}
	if account != "" {
		header.Set("ChatGPT-Account-ID", account)
	}
	if identity.Auth.Fedramp {
		header.Set("X-OpenAI-Fedramp", "true")
	}
	body, status, detail := s.listModels(ctx, codexModelsURL+"?client_version="+codexVersion, header,
		"ChatGPT rejected the sign-in. Run codex login again, then replace the credential.")
	if status != "" {
		return status, detail
	}
	var list struct {
		Models []json.RawMessage `json:"models"`
	}
	if json.Unmarshal(body, &list) != nil || list.Models == nil {
		return CheckUnknown, "Could not test: the service's answer was not a models list. Try again."
	}
	return CheckValid, "ChatGPT accepted the sign-in."
}

// listModels returns the body of an accepted request, or the result to record.
func (s *Service) listModels(ctx context.Context, address string, header http.Header, refused string) ([]byte, string, string) {
	ctx, cancel := context.WithTimeout(ctx, s.CheckTimeout)
	defer cancel()
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, address, nil)
	if err != nil {
		return nil, CheckUnknown, "Could not test: the stored credential cannot be sent. Replace the credential."
	}
	request.Header = header
	response, err := s.Client.Do(request)
	var body []byte
	if err == nil {
		defer response.Body.Close()
		if response.StatusCode == http.StatusOK {
			body, err = io.ReadAll(io.LimitReader(response.Body, maxModelsResponse))
		}
	}
	// The error can quote the request, so only its kind is reported.
	if errors.Is(ctx.Err(), context.DeadlineExceeded) {
		return nil, CheckUnknown, "Could not test: the service did not answer in time. Try again."
	}
	if err != nil {
		return nil, CheckUnknown, "Could not test: the service could not be reached. Check the server's network and try again."
	}
	switch code := response.StatusCode; {
	case code == http.StatusOK:
		return body, "", ""
	case code == http.StatusUnauthorized:
		return nil, CheckRefused, refused
	case code == http.StatusTooManyRequests:
		return nil, CheckUnknown, "Could not test: the service is limiting requests (429). Try again later."
	case code >= 500:
		return nil, CheckUnknown, fmt.Sprintf("Could not test: the service had an error (%d). Try again later.", code)
	default:
		// Includes 403, which a restricted key or a blocked network also gets.
		return nil, CheckUnknown, fmt.Sprintf("Could not test: the service did not allow the models request (%d). The credential may still work.", code)
	}
}
