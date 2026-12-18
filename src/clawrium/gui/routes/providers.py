"""Provider management API routes.

CRUD operations for LLM providers. Wraps the existing
clawrium.core.providers.storage module.
"""

import asyncio
import logging
import re
from typing import Any, Literal

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel, Field

from clawrium.core.providers.models import (
    load_model_catalog,
    get_models_for_provider,
    search_models,
)
from clawrium.core.providers.storage import (
    PROVIDER_MODELS,
    DuplicateProviderError,
    InvalidLiteLLMUrlError,
    InvalidOllamaUrlError,
    InvalidProviderNameError,
    InvalidProviderTypeError,
    ProviderValidationError,
    create_provider as create_provider_record,
    is_legacy_provider_type,
    legacy_provider_message,
    provider_family,
    get_provider,
    load_providers,
    remove_provider,
    update_provider,
    validate_litellm_url,
    validate_ollama_url,
    validate_provider_name,
    validate_provider_type,
    get_provider_api_key,
    set_provider_api_key,
    remove_provider_api_key,
    get_provider_aws_credentials,
    set_provider_aws_credentials,
    remove_provider_aws_credentials,
)

# Default AWS region used by bedrock when the operator does not specify one.
# Matches the template-side default in the hermes/openclaw env templates.
DEFAULT_BEDROCK_REGION = "us-east-1"

# Bedrock region is interpolated into URL templates
# (e.g. `bedrock-runtime.<region>.amazonaws.com`). Constrain it to the
# AWS region character set so a crafted value can't redirect signed
# requests. Free text from the user perspective — they pick the region —
# but only [a-z0-9-] is accepted.
_REGION_PATTERN = re.compile(r"^[a-z0-9][a-z0-9-]{0,30}[a-z0-9]$")


def _validate_region(region: str) -> str:
    """Normalize and validate a bedrock region string.

    Raises HTTPException(400) on empty or out-of-charset input.
    """
    cleaned = (region or "").strip().lower()
    if not cleaned or not _REGION_PATTERN.match(cleaned):
        raise HTTPException(
            status_code=400,
            detail=(
                "Invalid region. Must be lowercase alphanumerics and "
                "hyphens (AWS region format, e.g. 'us-east-1')."
            ),
        )
    return cleaned

# Accelerator vendor is a UI-level hint for local-inference providers
# (ollama) so the topology view can render the right brand badge. Only
# "nvidia" / "amd" are accepted; ollama defaults to "nvidia" when omitted.
AcceleratorVendor = Literal["nvidia", "amd"]
LOCAL_INFERENCE_TYPES = frozenset({"ollama"})
DEFAULT_ACCELERATOR_VENDOR: AcceleratorVendor = "nvidia"

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/providers", tags=["providers"])


def _serialize_provider(p: dict) -> dict:
    """Shape a stored provider record for the API response.

    Surfaces `has_api_key` for cloud providers and `has_aws_credentials` +
    `region` for bedrock providers so the GUI can render the right
    affordances without reaching into the secrets store.
    """
    name = p["name"]
    has_key = False
    try:
        has_key = get_provider_api_key(name) is not None
    except Exception:
        logger.warning("get_provider_api_key failed for %s", name, exc_info=True)

    has_aws = False
    if p.get("type") in ("bedrock-access-keys", "bedrock"):
        try:
            access, secret = get_provider_aws_credentials(name)
            has_aws = access is not None and secret is not None
        except Exception:
            logger.warning(
                "get_provider_aws_credentials failed for %s", name, exc_info=True
            )

    return {
        "name": name,
        "type": p["type"],
        "endpoint": p.get("endpoint"),
        "default_model": p.get("default_model"),
        "available_models": p.get("available_models"),
        "has_api_key": has_key,
        "accelerator_vendor": _resolve_accelerator_vendor(p),
        "region": p.get("region"),
        "has_aws_credentials": has_aws,
        "created_at": p.get("created_at"),
        "updated_at": p.get("updated_at"),
    }


def _resolve_accelerator_vendor(provider: dict) -> str | None:
    """Return the effective accelerator_vendor for a provider record.

    Local-inference providers (ollama) without an explicit value default
    to "nvidia" so the topology view always has a brand to render.
    """
    stored = provider.get("accelerator_vendor")
    if stored in ("nvidia", "amd"):
        return stored
    if provider.get("type") in LOCAL_INFERENCE_TYPES:
        return DEFAULT_ACCELERATOR_VENDOR
    return None


# Length caps prevent multi-MB credential payloads and bound any value
# that flows into rendered templates (env files, URL fragments).
_API_KEY_MAX = 512
_AWS_ACCESS_KEY_MAX = 128
_AWS_SECRET_KEY_MAX = 256
_REGION_MAX = 32
_ENDPOINT_MAX = 512
_DEFAULT_MODEL_MAX = 128

# `default_model` is interpolated verbatim into hermes / openclaw env
# templates; constrain it to a printable-ASCII subset that mirrors model
# IDs in the catalog. Catches bidi/control-character injection without
# rejecting legitimate model names.
_DEFAULT_MODEL_PATTERN = re.compile(r"^[A-Za-z0-9._:/+\- @]{1,128}$")


def _validate_default_model(value: str | None) -> str | None:
    if value is None:
        return None
    if not _DEFAULT_MODEL_PATTERN.match(value):
        raise HTTPException(
            status_code=400,
            detail=(
                "Invalid default_model. Must be 1–128 printable ASCII "
                "characters (letters, digits, `._:/+- @`)."
            ),
        )
    return value


class ProviderCreate(BaseModel):
    """Request body for creating a provider."""

    name: str
    type: str
    endpoint: str | None = Field(default=None, max_length=_ENDPOINT_MAX)
    default_model: str | None = Field(default=None, max_length=_DEFAULT_MODEL_MAX)
    api_key: str | None = Field(default=None, max_length=_API_KEY_MAX)
    accelerator_vendor: AcceleratorVendor | None = None
    aws_access_key_id: str | None = Field(default=None, max_length=_AWS_ACCESS_KEY_MAX)
    aws_secret_access_key: str | None = Field(
        default=None, max_length=_AWS_SECRET_KEY_MAX
    )
    region: str | None = Field(default=None, max_length=_REGION_MAX)


class ProviderUpdate(BaseModel):
    """Request body for updating a provider."""

    default_model: str | None = Field(default=None, max_length=_DEFAULT_MODEL_MAX)
    endpoint: str | None = Field(default=None, max_length=_ENDPOINT_MAX)
    api_key: str | None = Field(default=None, max_length=_API_KEY_MAX)
    accelerator_vendor: AcceleratorVendor | None = None
    aws_access_key_id: str | None = Field(default=None, max_length=_AWS_ACCESS_KEY_MAX)
    aws_secret_access_key: str | None = Field(
        default=None, max_length=_AWS_SECRET_KEY_MAX
    )
    region: str | None = Field(default=None, max_length=_REGION_MAX)


@router.get("")
async def list_providers():
    """List all configured providers."""
    providers = await asyncio.to_thread(load_providers)
    # Mask API keys - just indicate if configured
    result = []
    for p in providers:
        result.append(_serialize_provider(p))
    return {"providers": result}


@router.get("/types")
async def provider_types():
    """Get available provider types with rich model metadata from the catalog.

    Ollama returns an empty model list — its models are populated per-instance
    from the host's Ollama daemon via `available_models`, not from the catalog.
    """
    catalog = load_model_catalog()
    types = {}
    for ptype, info in PROVIDER_MODELS.items():
        if ptype == "ollama":
            models: list[dict] = []
        else:
            # Catalog buckets are keyed by family (both Bedrock ids share one).
            family = provider_family(ptype)
            models = list(catalog["providers"].get(family, {}).get("models", []))
        is_bedrock = info["family"] == "bedrock"
        types[ptype] = {
            "endpoint": info.get("endpoint"),
            "models": models,
            "requires_api_key": False if is_bedrock else info["requires_api_key"],
            "requires_endpoint": info["requires_endpoint"],
            "requires_aws_credentials": ptype == "bedrock-access-keys",
            "default_region": DEFAULT_BEDROCK_REGION if is_bedrock else None,
        }
    return {"types": types}


@router.get("/catalog")
async def model_catalog(
    provider: str | None = Query(None, description="Filter by provider type"),
    search: str | None = Query(None, description="Fuzzy search query"),
    limit: int = Query(100, ge=1, le=500),
):
    """Get the full model catalog with rich metadata.

    Optionally filter by provider or search by model name/ID.
    """
    if search:
        results = await asyncio.to_thread(search_models, search, provider, limit)
        # Add provider_type to each result
        catalog = load_model_catalog()
        provider_lookup: dict[str, str] = {}
        for ptype, pdata in catalog["providers"].items():
            for m in pdata["models"]:
                provider_lookup[m["id"]] = ptype

        return {
            "models": [
                {**m, "provider_type": provider_lookup.get(m["id"], "unknown")}
                for m in results
            ]
        }

    if provider:
        try:
            models = await asyncio.to_thread(get_models_for_provider, provider)
        except Exception:
            raise HTTPException(
                status_code=404, detail=f"Provider '{provider}' not in catalog"
            )
        return {"models": [{**m, "provider_type": provider} for m in models]}

    # Return all models from all providers
    catalog = load_model_catalog()
    all_models = []
    for ptype, pdata in catalog["providers"].items():
        for m in pdata["models"]:
            all_models.append({**m, "provider_type": ptype})

    return {"models": all_models[:limit]}


@router.get("/{name}")
async def get_provider_detail(name: str):
    """Get a single provider's details."""
    provider = await asyncio.to_thread(get_provider, name)
    if not provider:
        raise HTTPException(status_code=404, detail=f"Provider '{name}' not found")

    return _serialize_provider(provider)


def _validate_endpoint(ptype: str, endpoint: str | None) -> str | None:
    """SSRF-guard an operator-supplied endpoint for URL-based provider types."""
    if not endpoint:
        return endpoint
    try:
        if ptype in LOCAL_INFERENCE_TYPES:
            return validate_ollama_url(endpoint)
        if ptype == "vllm":
            return validate_litellm_url(endpoint)
    except (InvalidOllamaUrlError, InvalidLiteLLMUrlError) as e:
        raise HTTPException(status_code=400, detail=str(e))
    return endpoint


@router.post("")
async def create_provider(body: ProviderCreate):
    """Create a new provider."""
    try:
        validate_provider_name(body.name)
        validate_provider_type(body.type)
    except (InvalidProviderNameError, InvalidProviderTypeError) as e:
        raise HTTPException(status_code=400, detail=str(e))
    _validate_default_model(body.default_model)

    # Determine endpoint
    endpoint = body.endpoint
    if not endpoint and body.type in PROVIDER_MODELS:
        endpoint = PROVIDER_MODELS[body.type].get("endpoint")

    if body.type == "bedrock-sso":
        raise HTTPException(
            status_code=400,
            detail=(
                "bedrock-sso providers need AWS Identity Center settings; "
                "create them with `clawctl provider registry create --type bedrock-sso`."
            ),
        )

    # Apply SSRF guards for any provider type that accepts a user-supplied
    # endpoint (http(s) allowed, metadata IPs blocked).
    endpoint = _validate_endpoint(body.type, endpoint)

    # Reject mismatched credential families up front rather than silently
    # discarding them.
    _aws_fields_present = (
        body.aws_access_key_id is not None
        or body.aws_secret_access_key is not None
        or body.region is not None
    )
    existing = await asyncio.to_thread(get_provider, body.name)
    replacing = existing is not None and is_legacy_provider_type(existing.get("type"))
    if body.type == "bedrock-access-keys":
        if body.api_key:
            raise HTTPException(
                status_code=400,
                detail="Bedrock uses AWS credentials, not an API key.",
            )
        # A same-name re-registration may reuse the stored AWS keys.
        if (body.aws_access_key_id or body.aws_secret_access_key or not replacing) and (
            not body.aws_access_key_id or not body.aws_secret_access_key
        ):
            raise HTTPException(
                status_code=400,
                detail=(
                    "Bedrock requires aws_access_key_id and "
                    "aws_secret_access_key."
                ),
            )
    elif _aws_fields_present:
        raise HTTPException(
            status_code=400,
            detail=(
                "aws_access_key_id, aws_secret_access_key, and region are "
                "only valid for bedrock providers."
            ),
        )

    provider_record: dict[str, Any] = {
        "name": body.name,
        "type": body.type,
        "endpoint": endpoint,
        "default_model": body.default_model,
    }
    # Persist accelerator_vendor only for local-inference providers; storing
    # it on cloud providers would be misleading metadata.
    if body.type in LOCAL_INFERENCE_TYPES:
        provider_record["accelerator_vendor"] = (
            body.accelerator_vendor or DEFAULT_ACCELERATOR_VENDOR
        )
    if body.type == "bedrock-access-keys":
        # A re-registration without a region keeps the stored one.
        region = body.region or (None if replacing else DEFAULT_BEDROCK_REGION)
        if region is not None:
            provider_record["region"] = _validate_region(region)

    # create_provider writes credentials and the record together and rolls
    # the secrets back on failure. A same-name record whose type was
    # removed by #1083 is replaced in place, reusing its stored credentials
    # and settings when the request omits them.
    credentials: dict[str, Any] = {}
    if body.type == "bedrock-access-keys":
        if body.aws_access_key_id and body.aws_secret_access_key:
            credentials["aws_credentials"] = (
                body.aws_access_key_id,
                body.aws_secret_access_key,
            )
    elif body.api_key:
        credentials["api_key"] = body.api_key
    try:
        await asyncio.to_thread(
            create_provider_record,
            {k: v for k, v in provider_record.items() if v is not None},
            **credentials,
        )
    except DuplicateProviderError:
        raise HTTPException(
            status_code=409, detail=f"Provider '{body.name}' already exists"
        )
    except ProviderValidationError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception:
        logger.exception("Failed to create provider %s", body.name)
        raise HTTPException(
            status_code=500, detail="Failed to store provider credentials."
        )

    return {"success": True, "name": body.name}


@router.put("/{name}")
async def update_provider_endpoint(name: str, body: ProviderUpdate):
    """Update an existing provider."""
    provider = await asyncio.to_thread(get_provider, name)
    if not provider:
        raise HTTPException(status_code=404, detail=f"Provider '{name}' not found")

    # All schema validation runs before any write so a 400 on cross-field
    # checks cannot leave the provider record half-mutated.
    ptype = provider.get("type")
    if is_legacy_provider_type(ptype):
        raise HTTPException(status_code=409, detail=legacy_provider_message(provider))
    _validate_default_model(body.default_model)

    # AWS fields are bedrock-only; reject up-front rather than silently
    # dropping them on a non-bedrock provider.
    if ptype != "bedrock-access-keys" and (
        body.aws_access_key_id is not None
        or body.aws_secret_access_key is not None
        or (body.region is not None and ptype != "bedrock-sso")
    ):
        raise HTTPException(
            status_code=400,
            detail=(
                "aws_access_key_id, aws_secret_access_key, and region are "
                "only valid for bedrock providers."
            ),
        )
    # Empty strings on AWS credential fields are rejected — distinct from
    # `api_key=""` which is the documented "clear stored key" sentinel for
    # cloud providers. Mixing the two semantics is a footgun.
    if (
        body.aws_access_key_id is not None and body.aws_access_key_id == ""
    ) or (
        body.aws_secret_access_key is not None and body.aws_secret_access_key == ""
    ):
        raise HTTPException(
            status_code=400,
            detail=(
                "aws_access_key_id and aws_secret_access_key must be "
                "non-empty when provided."
            ),
        )
    # Bedrock endpoint is derived from `region`; an endpoint override on
    # a bedrock provider would silently diverge from the credentials and
    # is rejected.
    if ptype in ("bedrock-access-keys", "bedrock-sso") and body.endpoint is not None:
        raise HTTPException(
            status_code=400,
            detail="Bedrock endpoint is derived from `region`; pass `region` instead.",
        )
    # api_key is rejected on bedrock here (before write) so the same 400
    # doesn't fire after the non-credential updates have already landed.
    if ptype in ("bedrock-access-keys", "bedrock-sso") and body.api_key is not None:
        raise HTTPException(
            status_code=400,
            detail="Bedrock uses AWS credentials, not an API key.",
        )

    updates: dict[str, Any] = {}
    if body.default_model is not None:
        updates["default_model"] = body.default_model
    if body.endpoint is not None:
        endpoint_value = body.endpoint
        # Same SSRF guard as the create path. Endpoint overrides on
        # cloud providers (bedrock/openai/etc.) are accepted here without
        # additional validation because the broader cloud-endpoint
        # validation is out of scope for this PR; we only enforce the
        # documented invariant for local-inference endpoints.
        updates["endpoint"] = _validate_endpoint(ptype, endpoint_value)
    if (
        body.accelerator_vendor is not None
        and provider.get("type") in LOCAL_INFERENCE_TYPES
    ):
        updates["accelerator_vendor"] = body.accelerator_vendor
    if body.region is not None and ptype in ("bedrock-access-keys", "bedrock-sso"):
        updates["region"] = _validate_region(body.region)

    if updates:

        def _apply(existing: dict) -> dict:
            return {**existing, **updates}

        await asyncio.to_thread(update_provider, name, _apply)

    # Update credentials. For bedrock, allow rotating either AWS key
    # independently (paired with the existing counterpart); api_key on
    # bedrock and AWS fields on non-bedrock were already rejected above
    # before any write happened.
    if ptype == "bedrock-access-keys":
        if body.aws_access_key_id or body.aws_secret_access_key:
            try:
                existing_access, existing_secret = get_provider_aws_credentials(
                    name
                )
            except Exception:
                logger.exception("Failed to read AWS credentials for %s", name)
                raise HTTPException(
                    status_code=500,
                    detail="Failed to read existing AWS credentials.",
                )
            new_access = body.aws_access_key_id or existing_access
            new_secret = body.aws_secret_access_key or existing_secret
            if not new_access or not new_secret:
                raise HTTPException(
                    status_code=400,
                    detail=(
                        "Cannot rotate AWS credentials in isolation: provider "
                        "has no existing counterpart on file."
                    ),
                )
            try:
                set_provider_aws_credentials(name, new_access, new_secret)
            except Exception:
                logger.exception(
                    "Failed to store AWS credentials for %s", name
                )
                raise HTTPException(
                    status_code=500,
                    detail="Failed to store AWS credentials.",
                )
    elif ptype != "bedrock-sso":
        if body.api_key is not None:
            try:
                if body.api_key == "":
                    remove_provider_api_key(name)
                else:
                    set_provider_api_key(name, body.api_key)
            except Exception:
                logger.exception("Failed to update API key for %s", name)
                raise HTTPException(
                    status_code=500, detail="Failed to update API key."
                )

    return {"success": True, "name": name}


@router.delete("/{name}")
async def delete_provider(name: str):
    """Remove a provider."""
    provider = await asyncio.to_thread(get_provider, name)
    if not provider:
        raise HTTPException(status_code=404, detail=f"Provider '{name}' not found")

    try:
        await asyncio.to_thread(remove_provider, name)
    except Exception:
        # Don't leak filesystem paths or library internals from raised
        # exceptions back to the client. The exception is logged and a
        # generic 500 is returned.
        logger.exception("Failed to remove provider %s", name)
        raise HTTPException(
            status_code=500, detail="Failed to remove provider."
        )

    # Also remove credentials (api_key for cloud providers, AWS creds for
    # bedrock). Best-effort; storage cleanup must not fail the delete.
    try:
        remove_provider_api_key(name)
    except Exception:
        pass
    try:
        remove_provider_aws_credentials(name)
    except Exception:
        pass

    return {"success": True, "name": name}
