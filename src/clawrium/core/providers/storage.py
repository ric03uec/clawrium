"""Provider storage operations for Clawrium."""

import fcntl
import ipaddress
import json
import os
import re
import socket
import tempfile
from contextlib import contextmanager
from typing import Callable
from urllib.parse import quote, urlparse

import requests

from clawrium.core.config import get_config_dir, init_config_dir
from clawrium.core.providers.models import (
    ModelInfo,
    classify_text_capability,
    get_models_for_provider,
    is_non_text_model_id,
)

__all__ = [
    "PROVIDERS_FILE",
    "PROVIDER_MODELS",
    "CLAUDE_OAUTH_PROVIDER_TYPE",
    "PI_CODEX_OAUTH_PROVIDER_TYPE",
    "CODEX_OAUTH_PROVIDER_TYPE",
    "load_providers",
    "save_providers",
    "add_provider",
    "create_provider",
    "get_provider",
    "update_provider",
    "remove_provider",
    "validate_provider_name",
    "validate_provider_type",
    "provider_family",
    "replacement_type",
    "is_legacy_provider_type",
    "legacy_provider_message",
    "validate_ollama_url",
    "validate_litellm_url",
    "get_models_for_type",
    "fetch_ollama_models",
    "fetch_litellm_models",
    "fetch_bedrock_models",
    "fetch_openai_models",
    "fetch_anthropic_models",
    "fetch_openrouter_models",
    "fetch_vllm_models",
    "ProviderValidationError",
    "get_provider_instance_key",
    "set_provider_api_key",
    "get_provider_api_key",
    "remove_provider_api_key",
    "set_provider_aws_credentials",
    "get_provider_aws_credentials",
    "remove_provider_aws_credentials",
    "ProvidersFileCorruptedError",
    "DuplicateProviderError",
    "InvalidProviderTypeError",
    "InvalidProviderNameError",
    "OllamaConnectionError",
    "InvalidOllamaUrlError",
    "LiteLLMConnectionError",
    "InvalidLiteLLMUrlError",
]

PROVIDERS_FILE = "providers.json"
# Claude Code OAuth is imported into the selected agent's secret scope, never
# into provider metadata or provider-scoped secrets.
CLAUDE_OAUTH_PROVIDER_TYPE = "claude-code-oauth"
# Codex OAuth serves both the native Codex agent (agent-scoped OAuth document)
# and Pi (account-scoped login; Pi's own CLI still calls it "openai-codex").
CODEX_OAUTH_PROVIDER_TYPE = "codex-oauth"
PI_CODEX_OAUTH_PROVIDER_TYPE = CODEX_OAUTH_PROVIDER_TYPE

# Provider name pattern: starts with letter, alphanumeric/underscore/hyphen, 1-64 chars
PROVIDER_NAME_PATTERN = re.compile(r"^[a-zA-Z][a-zA-Z0-9_-]{0,63}$")


def _provider_metadata(auth_method: str, family: str, endpoint: str | None) -> dict:
    return {
        "auth_method": auth_method,
        "family": family,
        "endpoint": endpoint,
        "requires_api_key": auth_method
        in ("api-key", "url+api-key", "aws-static-keys"),
        "requires_endpoint": auth_method in ("url", "url+api-key"),
    }


# Provider type registry, in display order. The registry id is what
# providers.json stores and what the per-agent support tables check; the
# family is what renderers, templates and playbooks branch on. Model lists
# come from the catalog at src/clawrium/core/providers/models.json via
# clawrium.core.providers.models. Do not hardcode model IDs here.
PROVIDER_MODELS: dict[str, dict] = {
    _id: _provider_metadata(_auth, _family, _endpoint)
    for _id, _auth, _family, _endpoint in (
        ("anthropic-api-key", "api-key", "anthropic", "https://api.anthropic.com"),
        ("openai-api-key", "api-key", "openai", "https://api.openai.com/v1"),
        ("openrouter-api-key", "api-key", "openrouter", "https://openrouter.ai/api/v1"),
        ("ollama", "url", "ollama", None),
        ("vllm", "url+api-key", "vllm", None),
        ("claude-code-oauth", "oauth-import", "claude-code", None),
        ("claude-code-api-key", "api-key", "claude-code", "https://api.anthropic.com"),
        ("codex-oauth", "oauth-import", "codex", None),
        ("bedrock-sso", "aws-sso", "bedrock", None),
        ("bedrock-access-keys", "aws-static-keys", "bedrock", None),
    )
}

# Provider types removed by #1083. Records that still carry one load, list,
# get and delete normally, but never render: the operator re-registers them
# under the same name (see create_provider), which reuses the stored key.
_LEGACY_FAMILIES = {
    "openai": "openai",
    "anthropic": "anthropic",
    "openrouter": "openrouter",
    "bedrock": "bedrock",
    "litellm": "vllm",
    "claude-oauth": "claude-code",
    "openai-codex": "codex",
    "vertex": "vertex",
    "zai": "zai",
    "opencode": "opencode",
    "opencode-go": "opencode-go",
}
_REPLACEMENTS = {
    "openai": "openai-api-key",
    "anthropic": "anthropic-api-key",
    "openrouter": "openrouter-api-key",
    "litellm": "vllm",
    "claude-oauth": "claude-code-oauth",
    "openai-codex": "codex-oauth",
}


def is_legacy_provider_type(provider_type: object) -> bool:
    """Return True for a provider type removed by #1083."""
    return isinstance(provider_type, str) and provider_type in _LEGACY_FAMILIES


def provider_family(provider_type: str) -> str:
    """Resolve a current or legacy provider ID to its renderer family."""
    return PROVIDER_MODELS.get(provider_type, {}).get(
        "family", _LEGACY_FAMILIES.get(provider_type, provider_type)
    )


def replacement_type(record: dict) -> str | None:
    """Return the type a record should use now, or None if it has none.

    A record that already has a current type maps to itself.
    """
    provider_type = record.get("type")
    if provider_type in PROVIDER_MODELS:
        return provider_type
    if provider_type == "bedrock":
        source = record.get("credential_source")
        if source == "aws-sso":
            return "bedrock-sso"
        name = record.get("name")
        if source in (None, "aws-static-keys") and isinstance(name, str) and name:
            access_key, secret_key = get_provider_aws_credentials(name)
            if access_key and secret_key:
                return "bedrock-access-keys"
        return None
    return _REPLACEMENTS.get(provider_type)


def legacy_provider_message(record: dict) -> str:
    """Explain how to re-register a provider whose type was removed."""
    name = record.get("name") or "<name>"
    old = record.get("type")
    new = replacement_type(record)
    if new is None and old == "bedrock":
        return (
            f"provider {name!r} has type 'bedrock', which was split into "
            f"'bedrock-access-keys' and 'bedrock-sso'. Re-register it under the "
            f"same name with one of them: "
            f"clawctl provider registry create {name} --type bedrock-access-keys"
        )
    if new is None:
        return (
            f"provider {name!r} has type {old!r}, which is no longer supported "
            f"and has no direct replacement. Register a supported provider "
            f"type and attach it instead."
        )
    return (
        f"provider {name!r} has type {old!r}, which was renamed to {new!r}. "
        f"Re-register it under the same name to keep its stored credentials: "
        f"clawctl provider registry create {name} --type {new}"
    )


class ProvidersFileCorruptedError(Exception):
    """Raised when providers.json cannot be parsed."""

    pass


class DuplicateProviderError(Exception):
    """Raised when trying to add a provider that already exists."""

    pass


class InvalidProviderTypeError(Exception):
    """Raised when an invalid provider type is specified."""

    pass


class InvalidProviderNameError(Exception):
    """Raised when an invalid provider name is specified."""

    pass


class ProviderValidationError(Exception):
    """A provider could not validate credentials or list its models."""


class OllamaConnectionError(ProviderValidationError):
    """Raised when connection to Ollama server fails."""

    pass


class InvalidOllamaUrlError(Exception):
    """Raised when Ollama URL is invalid or points to a restricted address."""

    pass


class LiteLLMConnectionError(Exception):
    """Raised when connection to LiteLLM server fails."""

    pass


class InvalidLiteLLMUrlError(Exception):
    """Raised when LiteLLM URL is invalid or points to a restricted address."""

    pass


def validate_provider_name(name: str | None) -> None:
    """Validate provider name format.

    Args:
        name: Provider name to validate.

    Raises:
        InvalidProviderNameError: If name is None or doesn't match pattern.
    """
    if not isinstance(name, str):
        raise InvalidProviderNameError("Provider name must be a string")

    if not PROVIDER_NAME_PATTERN.match(name):
        raise InvalidProviderNameError(
            f"Invalid provider name '{name}'. "
            "Must start with a letter, contain only alphanumeric characters, "
            "underscores, or hyphens, and be 1-64 characters long."
        )


def validate_provider_type(provider_type: str) -> None:
    """Validate provider type.

    Args:
        provider_type: Provider type to validate.

    Raises:
        InvalidProviderTypeError: If type is not in PROVIDER_MODELS.
    """
    if provider_type not in PROVIDER_MODELS:
        valid_types = ", ".join(PROVIDER_MODELS)
        raise InvalidProviderTypeError(
            f"Invalid provider type '{provider_type}'. Valid types: {valid_types}"
        )


def _is_private_ip(ip_str: str) -> bool:
    """Check if an IP address is private, loopback, link-local, or reserved.

    Args:
        ip_str: IP address string.

    Returns:
        True if the IP is private/reserved, False otherwise.
    """
    try:
        ip = ipaddress.ip_address(ip_str)
        return (
            ip.is_private
            or ip.is_loopback
            or ip.is_link_local
            or ip.is_reserved
            or ip.is_multicast
            # AWS/cloud metadata endpoint
            or ip_str.startswith("169.254.")
        )
    except ValueError:
        # Not a valid IP address
        return False


def _is_metadata_endpoint(ip_str: str) -> bool:
    """Check if an IP address is a cloud metadata endpoint.

    Blocks the link-local range used by cloud provider metadata services
    (AWS 169.254.169.254, GCP 169.254.169.254, etc.).

    Args:
        ip_str: IP address string.

    Returns:
        True if the IP is a cloud metadata endpoint, False otherwise.
    """
    try:
        ip = ipaddress.ip_address(ip_str)
        return ip.is_link_local
    except ValueError:
        return False


def validate_ollama_url(url: str) -> str:
    """Validate Ollama server URL for security.

    Ensures the URL:
    - Has http or https scheme
    - Does not point to cloud metadata endpoints (169.254.x.x)

    Private and loopback addresses are allowed because Ollama is a self-hosted
    service typically running on local networks (e.g. http://192.168.1.17:11434).

    Args:
        url: URL to validate.

    Returns:
        Normalized URL (trailing slash removed).

    Raises:
        InvalidOllamaUrlError: If URL is invalid or points to a restricted address.
    """
    url = url.strip().rstrip("/")

    # ATX iter-2 W-SEC-1: reject characters that could break out of a
    # YAML/TOML/shell scalar in downstream template rendering. The
    # hermes config template renders this URL via yaml_quote() into a
    # single-quoted YAML scalar (the macro neutralizes the `'` escape
    # internally). The blocklist here is defense-in-depth in case
    # yaml_quote() is removed or bypassed in a future refactor — `"`
    # and `\` would be the dangerous characters in a double-quoted
    # scalar; whitespace and control characters are not valid in URLs
    # per RFC 3986 regardless of scalar style. ATX iter-3 S3.
    if any(ch in url for ch in ('"', "\\", "\n", "\r", "\t")):
        raise InvalidOllamaUrlError(
            "URL must not contain quote, backslash, or whitespace characters"
        )

    try:
        parsed = urlparse(url)
    except Exception as e:
        raise InvalidOllamaUrlError(f"Invalid URL format: {e}")

    # Check scheme
    if parsed.scheme not in ("http", "https"):
        raise InvalidOllamaUrlError(
            f"Invalid URL scheme '{parsed.scheme}'. Only http and https are allowed."
        )

    # Get hostname
    hostname = parsed.hostname
    if not hostname:
        raise InvalidOllamaUrlError("URL must include a hostname")

    # Resolve hostname to IP and block cloud metadata endpoints only.
    # Private/loopback IPs are allowed - Ollama runs on local networks.
    try:
        addr_info = socket.getaddrinfo(
            hostname, None, socket.AF_UNSPEC, socket.SOCK_STREAM
        )
        for family, _, _, _, sockaddr in addr_info:
            ip_str = sockaddr[0]
            if _is_metadata_endpoint(ip_str):
                raise InvalidOllamaUrlError(
                    f"URL resolves to a cloud metadata endpoint '{ip_str}'. "
                    "This address is not allowed for security."
                )
    except socket.gaierror:
        # Hostname doesn't resolve - let requests.get handle this later
        pass
    except InvalidOllamaUrlError:
        raise
    except Exception:
        # Other resolution errors - let requests.get handle this later
        pass

    return url


def validate_litellm_url(url: str) -> str:
    """Validate LiteLLM proxy URL for security.

    LiteLLM is an OpenAI-compatible proxy that is typically self-hosted on a
    local network, so the same trust model as Ollama applies: only cloud
    metadata endpoints are blocked; private and loopback addresses are allowed.

    Args:
        url: URL to validate.

    Returns:
        Normalized URL (trailing slash removed).

    Raises:
        InvalidLiteLLMUrlError: If URL is invalid or points to a restricted address.
    """
    try:
        return validate_ollama_url(url)
    except InvalidOllamaUrlError as e:
        raise InvalidLiteLLMUrlError(str(e))


def get_models_for_type(provider_type: str) -> list[str] | None:
    """Get available model IDs for a provider type.

    Args:
        provider_type: Provider type to get models for.

    Returns:
        List of model ID strings, or None for dynamic providers (like Ollama,
        LiteLLM).

    Raises:
        InvalidProviderTypeError: If type is not valid.
    """
    validate_provider_type(provider_type)
    if provider_type in ("ollama", "vllm"):
        return None
    from clawrium.core.providers.models import (
        ProviderNotFoundError,
        get_model_ids_for_provider,
    )

    try:
        return get_model_ids_for_provider(provider_type)
    except ProviderNotFoundError:
        return []


def _model_info(model_id: str, lab: str, **metadata) -> ModelInfo:
    model: ModelInfo = {
        "id": model_id,
        "name": model_id,
        "lab": lab,
        "context_window": 0,
        "tags": [],
    }
    model.update(metadata)
    return model


def _redact_response(text: str, credential: str) -> str:
    """Remove literal, JSON-escaped and percent-encoded forms of a credential."""
    if not credential:
        return text
    parts = []
    for char in credential:
        variants = {
            char,
            json.dumps(char, ensure_ascii=True)[1:-1],
            quote(char, safe=""),
            "".join(f"%{byte:02X}" for byte in char.encode()),
        }
        if ord(char) <= 0xFFFF:
            variants.add(f"\\u{ord(char):04x}")
        if char == "/":
            variants.add("\\/")
        parts.append("(?:" + "|".join(re.escape(v) for v in variants) + ")")
    # A marker absent from the key cannot recreate it across a replacement
    # boundary (unlike a fixed marker for very short credentials).
    marker = "\u2588"
    while marker.casefold() in credential.casefold():
        marker = chr(ord(marker) + 1)
    return re.sub("".join(parts), lambda _: marker, text, flags=re.IGNORECASE)


class _ProviderResponse(dict):
    """Parsed payload with its sanitized source for useful validation errors."""

    def __init__(self, data: dict, text: str, credential: str):
        super().__init__(data)
        self.text = text
        self.credential = credential


def _invalid_response(
    data: dict, message: str = "Invalid provider response"
) -> ProviderValidationError:
    text = getattr(data, "text", "")
    full_message = f"{message}: {text}" if text else message
    return ProviderValidationError(
        _redact_response(full_message, getattr(data, "credential", ""))
    )


def _request_models(
    url: str, headers: dict, credential: str, timeout: int, params=None
) -> dict:
    try:
        response = requests.get(
            url,
            headers=headers,
            timeout=timeout,
            allow_redirects=False,
            verify=True,
            params=params,
        )
        response.raise_for_status()
    except requests.exceptions.HTTPError as exc:
        response = exc.response
        text = response.text if response is not None else "HTTP error"
        raise ProviderValidationError(_redact_response(text, credential)) from None
    except requests.exceptions.RequestException:
        raise ProviderValidationError(
            _redact_response("Provider request failed or timed out", credential)
        ) from None
    text = response.text if isinstance(response.text, str) else ""
    text = _redact_response(text, credential)
    try:
        data = response.json()
        if not isinstance(data, dict):
            raise ValueError
        return _ProviderResponse(data, text, credential)
    except (ValueError, TypeError):
        raise _invalid_response(_ProviderResponse({}, text, credential)) from None


def _entries(data: dict, key: str) -> list[dict]:
    entries = data.get(key)
    if not isinstance(entries, list) or any(
        not isinstance(item, dict) for item in entries
    ):
        raise _invalid_response(data)
    return entries


def _positive_int(value: object) -> int | None:
    if isinstance(value, int) and not isinstance(value, bool) and value > 0:
        return value
    return None


def _catalog_models(entries: list[dict], provider: str, data: dict) -> list[ModelInfo]:
    catalog = {m["id"]: m for m in get_models_for_provider(provider)}
    result = []
    for entry in entries:
        model_id = entry.get("id")
        if not isinstance(model_id, str) or not model_id:
            raise _invalid_response(data)
        model = _model_info(model_id, provider)
        context = _positive_int(catalog.get(model_id, {}).get("context_window"))
        if context is not None:
            model["context_window"] = context
        for key in (
            "input_price_per_1k",
            "output_price_per_1k",
            "text_capable",
            "deprecated",
        ):
            if key in catalog.get(model_id, {}):
                model[key] = catalog[model_id][key]
        if "text_capable" not in model:
            capability = classify_text_capability(model_id, None)
            if capability is not None:
                model["text_capable"] = capability
        result.append(model)
    return result


def fetch_bedrock_models(
    region: str,
    access_key: str | None = None,
    secret_key: str | None = None,
    profile_name: str | None = None,
    timeout: int = 10,
) -> list[ModelInfo]:
    """List callable Bedrock text models using static keys or an AWS profile."""
    if not region or not (
        (bool(access_key) and bool(secret_key) and not profile_name)
        or (bool(profile_name) and not access_key and not secret_key)
    ):
        raise ProviderValidationError(
            "A region and either both AWS keys or a profile name are required"
        )

    import boto3
    from botocore.config import Config
    from botocore.exceptions import BotoCoreError, ClientError

    try:
        if profile_name:
            session = boto3.Session(profile_name=profile_name, region_name=region)
        else:
            session = boto3.Session(
                aws_access_key_id=access_key,
                aws_secret_access_key=secret_key,
                region_name=region,
            )
        client = session.client(
            "bedrock", config=Config(connect_timeout=timeout, read_timeout=timeout)
        )
        data = client.list_foundation_models()
    except (BotoCoreError, ClientError) as exc:
        message = str(exc)
        for credential in (access_key, secret_key):
            if credential:
                message = _redact_response(message, credential)
        raise ProviderValidationError(message) from None

    if not isinstance(data, dict):
        raise ProviderValidationError("Invalid provider response")
    entries = _entries(data, "modelSummaries")
    eligible = []
    for entry in entries:
        lifecycle = entry.get("modelLifecycle")
        output = entry.get("outputModalities")
        inference = entry.get("inferenceTypesSupported")
        model_id = entry.get("modelId")
        if (
            not isinstance(lifecycle, dict)
            or not isinstance(lifecycle.get("status"), str)
            or not isinstance(output, list)
            or not all(isinstance(item, str) for item in output)
            or not isinstance(inference, list)
            or not all(isinstance(item, str) for item in inference)
            or not isinstance(model_id, str)
            or not model_id
        ):
            raise ProviderValidationError("Invalid provider response")
        if (
            lifecycle["status"] == "ACTIVE"
            and "TEXT" in output
            and "ON_DEMAND" in inference
        ):
            eligible.append({"id": model_id})
    models = _catalog_models(eligible, "bedrock", data)
    for model in models:
        if "text_capable" not in model:
            model["text_capable"] = not is_non_text_model_id(model["id"])
    return models


def fetch_openai_models(api_key: str, timeout: int = 10) -> list[ModelInfo]:
    data = _request_models(
        "https://api.openai.com/v1/models",
        {"Authorization": f"Bearer {api_key}"},
        api_key,
        timeout,
    )
    return _catalog_models(_entries(data, "data"), "openai", data)


def fetch_anthropic_models(api_key: str, timeout: int = 10) -> list[ModelInfo]:
    headers = {"x-api-key": api_key, "anthropic-version": "2023-06-01"}
    models = []
    cursor = None
    seen = set()
    while True:
        data = _request_models(
            "https://api.anthropic.com/v1/models",
            headers,
            api_key,
            timeout,
            {"after_id": cursor} if cursor else None,
        )
        models.extend(_catalog_models(_entries(data, "data"), "anthropic", data))
        if not data.get("has_more", False):
            break
        cursor = data.get("last_id")
        if not isinstance(cursor, str) or not cursor or cursor in seen:
            raise _invalid_response(data, "Invalid provider pagination response")
        seen.add(cursor)
    return models


def fetch_openrouter_models(api_key: str, timeout: int = 10) -> list[ModelInfo]:
    data = _request_models(
        "https://openrouter.ai/api/v1/models/user",
        {"Authorization": f"Bearer {api_key}"},
        api_key,
        timeout,
    )
    models = []
    for entry in _entries(data, "data"):
        model_id = entry.get("id")
        if not isinstance(model_id, str) or not model_id:
            raise _invalid_response(data)
        model = _model_info(model_id, "openrouter")
        pricing = entry.get("pricing") or {}
        if not isinstance(pricing, dict):
            raise _invalid_response(data)
        try:
            # A per-request fee makes per-token prices misleading. Other keys
            # (cache, web_search, image, overrides lists) are optional extras.
            # A negative fee marks variable pricing, so it is unknown too.
            request_fee = pricing.get("request")
            has_extra_cost = request_fee is not None and float(request_fee) != 0
        except (ValueError, TypeError):
            raise _invalid_response(data) from None
        for source, target in (
            ("prompt", "input_price_per_1k"),
            ("completion", "output_price_per_1k"),
        ):
            try:
                value = (
                    float(pricing[source]) if pricing.get(source) is not None else None
                )
                model[target] = (
                    value * 1000
                    if not has_extra_cost
                    and value is not None
                    and 0 <= value < float("inf")
                    else None
                )
            except (ValueError, TypeError):
                raise _invalid_response(data) from None
        context = _positive_int(entry.get("context_length"))
        if context is not None:
            model["context_window"] = context
        architecture = entry.get("architecture")
        if architecture is None:
            architecture = {}
        if not isinstance(architecture, dict):
            raise _invalid_response(data)
        output = architecture.get("output_modalities")
        if output is not None and (
            not isinstance(output, list)
            or not all(isinstance(item, str) and item for item in output)
        ):
            raise _invalid_response(data)
        capability = classify_text_capability(model_id, output)
        if capability is not None:
            model["text_capable"] = capability
        models.append(model)
    return models


def fetch_vllm_models(
    endpoint: str, api_key: str, timeout: int = 10
) -> list[ModelInfo]:
    try:
        endpoint = validate_ollama_url(endpoint)
    except InvalidOllamaUrlError:
        raise ProviderValidationError(
            _redact_response("Invalid vLLM endpoint", api_key)
        ) from None
    data = _request_models(
        f"{endpoint}/v1/models",
        {"Authorization": f"Bearer {api_key}"},
        api_key,
        timeout,
    )
    models = []
    for entry in _entries(data, "data"):
        model_id = entry.get("id")
        if not isinstance(model_id, str) or not model_id:
            raise _invalid_response(data)
        model = _model_info(
            model_id, "vllm", text_capable=not is_non_text_model_id(model_id)
        )
        context = _positive_int(entry.get("max_model_len"))
        if context is not None:
            model["context_window"] = context
        models.append(model)
    return models


def fetch_ollama_models(endpoint: str, timeout: int = 10) -> list[ModelInfo]:
    """Fetch available models from an Ollama server.

    Args:
        endpoint: Base URL of Ollama server (e.g., http://localhost:11434).
                  Must be validated with validate_ollama_url() first.
        timeout: Request timeout in seconds.

    Returns:
        Model metadata for models available on the server.

    Raises:
        OllamaConnectionError: If connection fails or response is invalid.
    """
    # Normalize endpoint (remove trailing slash)
    endpoint = validate_ollama_url(endpoint)
    url = f"{endpoint}/api/tags"

    try:
        response = requests.get(
            url, timeout=timeout, allow_redirects=False, verify=True
        )
        response.raise_for_status()
        data = response.json()

        # Ollama returns {"models": [{"name": "llama3:latest", ...}, ...]}
        models = data.get("models", [])
        if not isinstance(models, list):
            message = (
                "Invalid response from Ollama server: expected 'models' to be a list"
            )
            text = response.text if isinstance(response.text, str) else ""
            error = OllamaConnectionError(f"{message}: {text}" if text else message)
            error.user_message = message
            raise error

        return [
            _model_info(
                m["name"], "ollama", text_capable=not is_non_text_model_id(m["name"])
            )
            for m in models
            if isinstance(m, dict) and isinstance(m.get("name"), str) and m["name"]
        ]

    except requests.exceptions.ConnectionError:
        raise OllamaConnectionError(
            f"Could not connect to Ollama server at {endpoint}. "
            "Ensure the server is running."
        )
    except requests.exceptions.Timeout:
        raise OllamaConnectionError(
            f"Connection to Ollama server at {endpoint} timed out."
        )
    except requests.exceptions.HTTPError as e:
        status = e.response.status_code if e.response is not None else "unknown"
        body = e.response.text if e.response is not None else ""
        error = OllamaConnectionError(f"Ollama server returned error: {status}: {body}")
        error.user_message = f"Ollama server returned error: {status}"
        raise error from None
    except (ValueError, KeyError, TypeError, AttributeError) as e:
        message = f"Invalid response from Ollama server: {e}"
        text = response.text if isinstance(response.text, str) else ""
        error = OllamaConnectionError(f"{message}: {text}" if text else message)
        error.user_message = message
        raise error from None


def fetch_litellm_models(endpoint: str, api_key: str, timeout: int = 10) -> list[str]:
    """Fetch available models from a LiteLLM (OpenAI-compatible) proxy.

    Args:
        endpoint: Base URL of the proxy (e.g., http://192.168.1.17:4000).
                  Must be validated with validate_litellm_url() first.
        api_key: Bearer token to authenticate against the proxy.
        timeout: Request timeout in seconds.

    Returns:
        List of model IDs reported by the proxy's /v1/models endpoint.

    Raises:
        LiteLLMConnectionError: If connection fails or response is invalid.
    """
    endpoint = endpoint.rstrip("/")
    url = f"{endpoint}/v1/models"
    headers = {"Authorization": f"Bearer {api_key}"}

    try:
        response = requests.get(
            url,
            headers=headers,
            timeout=timeout,
            allow_redirects=False,
            verify=True,
        )
        response.raise_for_status()
        data = response.json()

        # OpenAI shape: {"data": [{"id": "model-id", ...}, ...]}
        models = data.get("data", [])
        if not isinstance(models, list):
            raise LiteLLMConnectionError(
                "Invalid response from LiteLLM server: expected 'data' to be a list"
            )

        return [m.get("id", "") for m in models if isinstance(m, dict) and m.get("id")]

    except requests.exceptions.ConnectionError:
        raise LiteLLMConnectionError(
            f"Could not connect to LiteLLM server at {endpoint}. "
            "Ensure the proxy is running."
        )
    except requests.exceptions.Timeout:
        raise LiteLLMConnectionError(
            f"Connection to LiteLLM server at {endpoint} timed out."
        )
    except requests.exceptions.HTTPError as e:
        status = e.response.status_code if e.response is not None else "unknown"
        raise LiteLLMConnectionError(f"LiteLLM server returned error: {status}")
    except (json.JSONDecodeError, KeyError, TypeError) as e:
        raise LiteLLMConnectionError(f"Invalid response from LiteLLM server: {e}")


# Provider API key storage using secrets module


def get_provider_instance_key(provider_name: str) -> str:
    """Generate secrets instance key for a provider.

    Args:
        provider_name: Name of the provider.

    Returns:
        Instance key in format "provider:{name}".
    """
    return f"provider:{provider_name}"


def set_provider_api_key(provider_name: str, api_key: str) -> bool:
    """Store API key for a provider securely.

    Uses the secrets module to store the API key.

    Args:
        provider_name: Name of the provider.
        api_key: API key to store.

    Returns:
        True if new secret created, False if existing secret updated.
    """
    from clawrium.core.secrets import set_instance_secret

    instance_key = get_provider_instance_key(provider_name)
    return set_instance_secret(
        instance_key,
        "API_KEY",
        api_key,
        description=f"API key for provider {provider_name}",
    )


def get_provider_api_key(provider_name: str) -> str | None:
    """Retrieve API key for a provider.

    Args:
        provider_name: Name of the provider.

    Returns:
        API key if found, None otherwise.
    """
    from clawrium.core.secrets import get_instance_secrets

    instance_key = get_provider_instance_key(provider_name)
    secrets = get_instance_secrets(instance_key)
    if "API_KEY" in secrets:
        return secrets["API_KEY"]["value"]
    return None


def remove_provider_api_key(provider_name: str) -> bool:
    """Remove API key for a provider.

    Args:
        provider_name: Name of the provider.

    Returns:
        True if secret was removed, False if it didn't exist.
    """
    from clawrium.core.secrets import remove_instance_secret

    instance_key = get_provider_instance_key(provider_name)
    return remove_instance_secret(instance_key, "API_KEY")


def set_provider_aws_credentials(
    provider_name: str, access_key: str, secret_key: str
) -> bool:
    """Store AWS credentials for a Bedrock provider securely.

    Uses the secrets module to store both AWS Access Key ID and Secret Access Key.

    Args:
        provider_name: Name of the provider.
        access_key: AWS Access Key ID.
        secret_key: AWS Secret Access Key.

    Returns:
        True if new secrets created, False if existing secrets updated.
    """
    from clawrium.core.secrets import set_instance_secret

    instance_key = get_provider_instance_key(provider_name)
    created1 = set_instance_secret(
        instance_key,
        "AWS_ACCESS_KEY_ID",
        access_key,
        description=f"AWS access key for provider {provider_name}",
    )
    created2 = set_instance_secret(
        instance_key,
        "AWS_SECRET_ACCESS_KEY",
        secret_key,
        description=f"AWS secret key for provider {provider_name}",
    )
    return created1 and created2


def get_provider_aws_credentials(provider_name: str) -> tuple[str | None, str | None]:
    """Retrieve AWS credentials for a Bedrock provider.

    Args:
        provider_name: Name of the provider.

    Returns:
        Tuple of (access_key, secret_key). Either value may be None if not found.
    """
    from clawrium.core.secrets import get_instance_secrets

    instance_key = get_provider_instance_key(provider_name)
    secrets = get_instance_secrets(instance_key)
    access_key = None
    secret_key = None
    if "AWS_ACCESS_KEY_ID" in secrets:
        access_key = secrets["AWS_ACCESS_KEY_ID"]["value"]
    if "AWS_SECRET_ACCESS_KEY" in secrets:
        secret_key = secrets["AWS_SECRET_ACCESS_KEY"]["value"]
    return (access_key, secret_key)


def remove_provider_aws_credentials(provider_name: str) -> bool:
    """Remove AWS credentials for a Bedrock provider.

    Args:
        provider_name: Name of the provider.

    Returns:
        True if any secret was removed, False if neither existed.
    """
    from clawrium.core.secrets import remove_instance_secret

    instance_key = get_provider_instance_key(provider_name)
    removed1 = remove_instance_secret(instance_key, "AWS_ACCESS_KEY_ID")
    removed2 = remove_instance_secret(instance_key, "AWS_SECRET_ACCESS_KEY")
    return removed1 or removed2


def load_providers() -> list[dict]:
    """Load providers from JSON file.

    Returns:
        List of provider dictionaries. Empty list if file doesn't exist.

    Raises:
        ProvidersFileCorruptedError: If providers.json exists but cannot be parsed.
    """
    providers_path = get_config_dir() / PROVIDERS_FILE
    if not providers_path.exists():
        return []

    try:
        with open(providers_path) as f:
            data = json.load(f)
            # Validate it's a list of dicts
            if not isinstance(data, list):
                raise ProvidersFileCorruptedError(
                    f"providers.json is not a list: {providers_path}"
                )
            if not all(isinstance(p, dict) for p in data):
                raise ProvidersFileCorruptedError(
                    f"providers.json contains invalid entries (expected list of objects): {providers_path}"
                )
            return data
    except json.JSONDecodeError as e:
        raise ProvidersFileCorruptedError(
            f"providers.json is corrupted: {e}. "
            f"Backup the file and delete it to recover: {providers_path}"
        ) from e


@contextmanager
def _providers_lock():
    """Context manager for exclusive access to providers.json.

    Uses fcntl.flock for advisory locking to prevent TOCTOU races
    when multiple processes try to modify providers.json concurrently.
    """
    config_dir = init_config_dir()
    lock_path = config_dir / ".providers.lock"

    # Create lock file if it doesn't exist
    lock_fd = os.open(str(lock_path), os.O_CREAT | os.O_RDWR, 0o600)
    try:
        fcntl.flock(lock_fd, fcntl.LOCK_EX)
        yield
    finally:
        fcntl.flock(lock_fd, fcntl.LOCK_UN)
        os.close(lock_fd)


def _save_providers_atomic(providers: list[dict], config_dir) -> None:
    """Internal: Write providers atomically without acquiring lock.

    This function performs the atomic write (temp file + rename).
    Caller MUST hold the _providers_lock().

    Args:
        providers: List of provider dictionaries.
        config_dir: Path to config directory.
    """
    providers_path = config_dir / PROVIDERS_FILE
    fd, tmp_path = tempfile.mkstemp(dir=config_dir, suffix=".tmp")
    try:
        # Set restrictive permissions on temp file before writing (survives rename)
        os.fchmod(fd, 0o600)
        with os.fdopen(fd, "w") as f:
            json.dump(providers, f, indent=2)
        os.replace(tmp_path, providers_path)
    except Exception:
        # Clean up temp file on failure
        try:
            os.unlink(tmp_path)
        except OSError:
            pass
        raise


def save_providers(providers: list[dict]) -> None:
    """Save providers to JSON file atomically with file locking.

    Creates config directory if it doesn't exist.
    Uses atomic write (temp file + rename) to prevent data loss on crash.
    Uses fcntl.flock to prevent concurrent write races.

    Args:
        providers: List of provider dictionaries to save.
    """
    # Ensure config directory exists
    config_dir = init_config_dir()

    with _providers_lock():
        _save_providers_atomic(providers, config_dir)


def add_provider(provider: dict) -> None:
    """Add a provider to the registry atomically.

    Acquires exclusive lock for the entire load-modify-save operation
    to prevent TOCTOU races from concurrent add_provider calls.

    Args:
        provider: Provider dictionary to add.

    Raises:
        DuplicateProviderError: If provider name already exists.
        InvalidProviderNameError: If provider name is invalid.
    """
    name = provider.get("name")
    validate_provider_name(name)

    with _providers_lock():
        providers = load_providers()

        # Check for duplicate
        for existing in providers:
            if existing.get("name") == name:
                raise DuplicateProviderError(f"Provider '{name}' already exists")

        providers.append(provider)

        # Save without re-acquiring lock
        config_dir = init_config_dir()
        _save_providers_atomic(providers, config_dir)


# Settings a same-name re-registration carries over from a legacy record when
# the new record leaves them unset.
_REUSED_FIELDS = (
    "endpoint",
    "region",
    "default_model",
    "context_window",
    "max_tokens",
    "aws_profile",
    "sso_start_url",
    "sso_region",
    "sso_account_id",
    "sso_role_name",
)
_BACKUP_FILE = "providers.json.pre-1070.bak"


def _reuse_legacy_settings(existing: dict, record: dict) -> dict:
    merged = dict(record)
    for key in _REUSED_FIELDS:
        if merged.get(key) is None and existing.get(key) is not None:
            merged[key] = existing[key]
    # Re-registration keeps the provider's original creation time.
    if existing.get("created_at") is not None:
        merged["created_at"] = existing["created_at"]
    return merged


def _require_credentials(
    record: dict, api_key: str | None, aws_credentials: tuple[str, str] | None
) -> None:
    """Reject a create that has neither a new nor a stored credential."""
    name = record["name"]
    auth = PROVIDER_MODELS[record["type"]]["auth_method"]
    if auth in ("api-key", "url+api-key") and api_key is None:
        if not get_provider_api_key(name):
            raise ProviderValidationError(
                f"Provider '{name}' needs an API key and none is stored"
            )
    if auth == "aws-static-keys" and aws_credentials is None:
        if not all(get_provider_aws_credentials(name)):
            raise ProviderValidationError(
                f"Provider '{name}' needs AWS access keys and none are stored"
            )


def _backup_providers_once() -> None:
    """Copy providers.json to the pre-#1070 backup unless one exists."""
    config_dir = init_config_dir()
    source = config_dir / PROVIDERS_FILE
    target = config_dir / _BACKUP_FILE
    if target.exists() or not source.exists():
        return
    data = source.read_bytes()
    fd = os.open(target, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "wb") as handle:
        handle.write(data)


def create_provider(
    record: dict,
    *,
    api_key: str | None = None,
    aws_credentials: tuple[str, str] | None = None,
) -> None:
    """Create a provider and restore prior secrets on failure when possible.

    A same-name record whose type was removed by #1083 is replaced in place.
    Credentials not passed are reused from the stored secrets, and unset
    settings (endpoint, region, SSO profile, ...) from the old record.
    providers.json is copied once to providers.json.pre-1070.bak first.

    If rollback fails, providers.json is untouched and the same original error is
    re-raised with a note warning that credentials may have changed and must be reset.
    """
    from clawrium.core import secrets

    name = record.get("name")
    validate_provider_name(name)
    validate_provider_type(record.get("type"))
    with _providers_lock():
        providers = load_providers()
        existing = next((p for p in providers if p.get("name") == name), None)
        if existing is not None and not is_legacy_provider_type(existing.get("type")):
            raise DuplicateProviderError(f"Provider '{name}' already exists")
        if existing is not None:
            record = _reuse_legacy_settings(existing, record)
        _require_credentials(record, api_key, aws_credentials)
        if existing is None:
            updated = [*providers, record]
        else:
            updated = [record if p is existing else p for p in providers]
            _backup_providers_once()

        instance = get_provider_instance_key(name)
        keys = []
        if api_key is not None:
            keys.append("API_KEY")
        if aws_credentials is not None:
            keys.extend(("AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY"))
        previous = secrets.get_instance_secrets(instance)
        previous = {key: previous[key] for key in keys if key in previous}
        try:
            if api_key is not None:
                set_provider_api_key(name, api_key)
            if aws_credentials is not None:
                set_provider_aws_credentials(name, *aws_credentials)
            _save_providers_atomic(updated, init_config_dir())
        except Exception as original:
            try:
                if keys:
                    with secrets._secrets_lock():
                        current = secrets.load_secrets()
                        entries = current.get(instance, {})
                        if any(entries.get(key) != previous.get(key) for key in keys):
                            for key in keys:
                                if key in previous:
                                    entries[key] = previous[key]
                                else:
                                    entries.pop(key, None)
                            if entries:
                                current[instance] = entries
                            else:
                                current.pop(instance, None)
                            secrets._save_secrets_atomic(current, init_config_dir())
            except Exception:
                original.add_note(
                    f"Provider '{name}': stored credentials may have changed; "
                    "set them again."
                )
                raise original from None
            raise


def get_provider(name: str) -> dict | None:
    """Get a provider by name.

    Args:
        name: Provider name to search for.

    Returns:
        Provider dictionary if found, None otherwise.
    """
    providers = load_providers()
    for provider in providers:
        if provider.get("name") == name:
            return provider
    return None


def update_provider(name: str, updater: Callable[[dict], dict]) -> bool:
    """Atomically update a provider record.

    Acquires exclusive lock, loads providers, applies updater function,
    and saves in a single atomic operation. Prevents TOCTOU races.

    Args:
        name: The name of the provider to update.
        updater: Function that takes provider dict and returns updated provider dict.

    Returns:
        True if provider was found and updated, False if not found.
    """
    with _providers_lock():
        providers = load_providers()
        found = False
        for i, provider in enumerate(providers):
            if provider.get("name") == name:
                providers[i] = updater(provider)
                found = True
                break

        if found:
            # Save without re-acquiring lock (we already hold it)
            config_dir = init_config_dir()
            _save_providers_atomic(providers, config_dir)

        return found


def remove_provider(name: str) -> bool:
    """Remove a provider by name atomically.

    Acquires exclusive lock for the entire load-modify-save operation
    to prevent TOCTOU races from concurrent remove_provider calls.

    Args:
        name: The provider name to remove.

    Returns:
        True if provider was found and removed, False otherwise.
    """
    with _providers_lock():
        providers = load_providers()
        filtered = [p for p in providers if p.get("name") != name]

        if len(filtered) == len(providers):
            # No provider was removed
            return False

        # Save without re-acquiring lock
        config_dir = init_config_dir()
        _save_providers_atomic(filtered, config_dir)

        return True
