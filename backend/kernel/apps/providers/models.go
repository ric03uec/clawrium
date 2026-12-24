package providers

// The requests made to the model services. Each service is asked the way its
// own documentation describes, and every page of a paged list is read:
//
//   - OpenAI, GET /v1/models: developers.openai.com/api/reference, "List models".
//   - ChatGPT sign-in: as OpenAI's Codex client does it at rust-v0.180.0
//     (cc8ab2ea), codex-rs/model-provider/src/models_endpoint.rs and
//     codex-rs/codex-api/src/endpoint/models.rs.
//   - Claude, GET /v1/models with anthropic-version:
//     platform.claude.com/docs/en/api/models/list.
//   - OpenRouter, GET /api/v1/models, which is public, and GET /api/v1/key,
//     which needs the key: openrouter.ai/openapi.json.
//
// A service's own words are shown only with every part of the credential
// removed, and a transport error is never shown: it can quote the request.

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/ric03uec/clawrium/backend/kernel/system/redact"
)

const (
	openAIModelsURL     = "https://api.openai.com/v1/models"
	claudeModelsURL     = "https://api.anthropic.com/v1/models"
	claudeVersion       = "2026-10-21"
	openRouterModelsURL = "https://openrouter.ai/api/v1/models"
	openRouterKeyURL    = "https://openrouter.ai/api/v1/key"

	// The request Codex makes for a ChatGPT sign-in, at the version agents run.
	codexModelsURL = "https://chatgpt.com/backend-api/codex/models"
	codexVersion   = "0.180.0"

	// Far more than a page of models needs, and far more pages than a list has.
	maxModelsResponse = 8 << 20
	maxModelPages     = 200
)

// serviceError is a request that did not give what was asked for. Its words are
// safe to show.
type serviceError struct {
	// code is what the service answered, or 0 when there was no usable answer.
	code     int
	why      string
	timedOut bool
	// signIn marks a sign-in file that cannot be sent at all.
	signIn bool
}

func (e *serviceError) refused() bool {
	return e.signIn || e.code == http.StatusUnauthorized || e.code == http.StatusForbidden
}

// get returns the body of a request the service accepted.
func (s *Service) get(ctx context.Context, address string, header http.Header, secrets []string) ([]byte, *serviceError) {
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, address, nil)
	if err != nil {
		return nil, &serviceError{why: "the request could not be built"}
	}
	request.Header = header
	response, err := s.Client.Do(request)
	var body []byte
	if err == nil {
		defer response.Body.Close()
		limit := int64(maxModelsResponse)
		if response.StatusCode != http.StatusOK {
			limit = 8192
		}
		body, err = io.ReadAll(io.LimitReader(response.Body, limit))
	}
	if errors.Is(ctx.Err(), context.DeadlineExceeded) {
		return nil, &serviceError{why: "the model service did not answer in time", timedOut: true}
	}
	if err != nil {
		return nil, &serviceError{why: "the model service could not be reached"}
	}
	if response.StatusCode == http.StatusOK {
		return body, nil
	}
	var refusal struct {
		Error struct {
			Message string `json:"message"`
		} `json:"error"`
	}
	_ = json.Unmarshal(body, &refusal)
	reason := refusal.Error.Message
	for _, secret := range secrets {
		if secret != "" {
			reason = redact.Secret(reason, secret)
		}
	}
	if reason == "" {
		reason = "no reason was given"
	}
	return nil, &serviceError{code: response.StatusCode, why: fmt.Sprintf("the model service answered %d: %s", response.StatusCode, reason)}
}

var notAList = serviceError{why: "the model service's answer was not a models list"}

// keyHeader is how each service takes an API key.
func keyHeader(kind, key string) http.Header {
	header := http.Header{"Authorization": {"Bearer " + key}}
	if kind == claudeKey {
		header.Set("Anthropic-Version", claudeVersion)
	}
	return header
}

// checkKeyRequest makes the one request that shows whether a key is accepted.
func (s *Service) checkKeyRequest(ctx context.Context, kind, key string) *serviceError {
	address := openAIModelsURL
	switch kind {
	case claudeKey:
		address = claudeModelsURL + "?limit=1"
	case openRouterKey:
		// Its models list is public and says nothing about the key.
		address = openRouterKeyURL
	}
	ctx, cancel := context.WithTimeout(ctx, s.CheckTimeout)
	defer cancel()
	_, err := s.get(ctx, address, keyHeader(kind, key), []string{key})
	return err
}

// models checks the credential and returns the service's whole list, in the
// order it came.
func (s *Service) models(ctx context.Context, kind Type, credential string) ([]string, *serviceError) {
	ctx, cancel := context.WithTimeout(ctx, s.CheckTimeout)
	defer cancel()
	var ids []string
	var failed *serviceError
	switch kind.Type {
	case codexChatGPT:
		ids, failed = s.signInModels(ctx, []byte(credential))
	case openRouterKey:
		if _, failed = s.get(ctx, openRouterKeyURL, keyHeader(kind.Type, credential), []string{credential}); failed == nil {
			ids, failed = s.pagedModels(ctx, kind.Type, openRouterModelsURL, credential)
		}
	case claudeKey:
		ids, failed = s.pagedModels(ctx, kind.Type, claudeModelsURL+"?limit=1000", credential)
	default:
		ids, failed = s.pagedModels(ctx, kind.Type, openAIModelsURL, credential)
	}
	if failed == nil && len(ids) == 0 {
		failed = &serviceError{why: "the model service listed no models"}
	}
	return ids, failed
}

// pagedModels reads OpenAI's, Claude's and OpenRouter's lists to their end.
func (s *Service) pagedModels(ctx context.Context, kind, first, key string) ([]string, *serviceError) {
	ids := []string{}
	seen := map[string]bool{}
	for address := first; address != ""; {
		if seen[address] || len(seen) == maxModelPages {
			return nil, &serviceError{why: "the model service's list of models has no end"}
		}
		seen[address] = true
		body, failed := s.get(ctx, address, keyHeader(kind, key), []string{key})
		if failed != nil {
			return nil, failed
		}
		var page struct {
			Data []struct {
				ID string `json:"id"`
			} `json:"data"`
			HasMore bool   `json:"has_more"`
			LastID  string `json:"last_id"`
			Links   struct {
				Next string `json:"next"`
			} `json:"links"`
		}
		if json.Unmarshal(body, &page) != nil || page.Data == nil {
			return nil, &notAList
		}
		for _, model := range page.Data {
			if model.ID == "" {
				return nil, &notAList
			}
			ids = append(ids, model.ID)
		}
		var next string
		switch {
		case kind == openRouterKey:
			next = page.Links.Next
		case page.HasMore && page.LastID == "":
			return nil, &notAList
		case page.HasMore:
			parameter := "after"
			if kind == claudeKey {
				parameter = "after_id"
			}
			next = "?" + parameter + "=" + url.QueryEscape(page.LastID)
			if kind == claudeKey {
				next += "&limit=1000"
			}
		}
		if next == "" {
			break
		}
		current, err := url.Parse(address)
		if err != nil {
			return nil, &notAList
		}
		following, err := current.Parse(next)
		// The key follows the list only within the service that was asked.
		if err != nil || following.Scheme != current.Scheme || following.Host != current.Host {
			return nil, &serviceError{why: "the model service's next page is at another address"}
		}
		address = following.String()
	}
	return ids, nil
}

type signIn struct {
	Tokens struct {
		IDToken      string `json:"id_token"`
		AccessToken  string `json:"access_token"`
		RefreshToken string `json:"refresh_token"`
		AccountID    string `json:"account_id"`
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

const (
	noSignIn      = "the file has no ChatGPT sign-in; run codex login, then use ~/.codex/auth.json"
	expiredSignIn = "the sign-in in this file has expired; run codex login again, then use the new ~/.codex/auth.json"
)

// signInModels never uses the refresh token or rewrites the file: refresh
// tokens are replaced on use, so a refresh here could sign out the person's own
// Codex and the installed hosts.
func (s *Service) signInModels(ctx context.Context, file []byte) ([]string, *serviceError) {
	var stored signIn
	if json.Unmarshal(file, &stored) != nil || stored.Tokens.AccessToken == "" {
		return nil, &serviceError{why: noSignIn, signIn: true}
	}
	access, identity := claims(stored.Tokens.AccessToken), claims(stored.Tokens.IDToken)
	if access.Expiry != 0 && !s.now().Before(time.Unix(access.Expiry, 0)) {
		return nil, &serviceError{why: expiredSignIn, signIn: true}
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
	body, failed := s.get(ctx, codexModelsURL+"?client_version="+codexVersion, header,
		[]string{stored.Tokens.AccessToken, stored.Tokens.RefreshToken, stored.Tokens.IDToken})
	if failed != nil {
		return nil, failed
	}
	var list struct {
		Models []struct {
			Slug string `json:"slug"`
		} `json:"models"`
	}
	if json.Unmarshal(body, &list) != nil || list.Models == nil {
		return nil, &notAList
	}
	ids := []string{}
	for _, model := range list.Models {
		if model.Slug == "" {
			return nil, &notAList
		}
		ids = append(ids, model.Slug)
	}
	return ids, nil
}
