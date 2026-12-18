"""Model catalog operations for Clawrium.

Provides functions for loading, searching, and validating model IDs
from the JSON model catalog.
"""

import json
import re
from functools import lru_cache
from pathlib import Path
from typing import Literal, NotRequired, TypedDict

from fuzzyfinder import fuzzyfinder


class ModelInfo(TypedDict):
    """Model metadata structure."""

    id: str
    name: str
    lab: str
    context_window: int
    tags: list[str]
    input_price_per_1k: NotRequired[float | None]
    output_price_per_1k: NotRequired[float | None]
    default: NotRequired[bool | None]
    text_capable: NotRequired[bool | None]
    deprecated: NotRequired[bool | None]


class ProviderModels(TypedDict):
    """Provider models structure."""

    models: list[ModelInfo]


class ModelCatalog(TypedDict):
    """Root catalog structure."""

    version: str
    providers: dict[str, ProviderModels]


CATALOG_FILE = Path(__file__).parent / "models.json"


class ModelNotFoundError(Exception):
    """Raised when a model ID is not found in the catalog."""

    pass


class ProviderNotFoundError(Exception):
    """Raised when a provider is not found in the catalog."""

    pass


class CatalogLoadError(Exception):
    """Raised when the model catalog cannot be loaded."""

    pass


class NoModelsAvailableError(Exception):
    """Raised when a default cannot be selected from an empty model list."""


def is_non_text_model_id(model_id: str) -> bool:
    """Identify common embedding, reranking, and moderation model IDs."""
    model_id = model_id.lower()
    return any(term in model_id for term in ("embed", "rerank", "moderation")) or bool(
        re.search(r"(?:^|/)(?:bge|e5|gte)(?=$|[-_.:])", model_id)
    )


def classify_text_capability(
    model_id: str, output_modalities: list | None
) -> bool | None:
    """Classify output capability consistently for live and catalog models."""
    if is_non_text_model_id(model_id):
        return False
    if output_modalities:
        return all(modality == "text" for modality in output_modalities)
    return None


def _is_known_non_text(model: ModelInfo) -> bool:
    text_capable = model.get("text_capable")
    return text_capable is False or (
        text_capable is None and is_non_text_model_id(model["id"])
    )


def select_default_model(
    models: list[ModelInfo],
) -> tuple[str, Literal["price", "recommended", "first-text", "first"]]:
    """Select a model by price, recommendation, text capability, or list order."""
    if not models:
        raise NoModelsAvailableError("No models available")

    priced = []
    for model in models:
        if _is_known_non_text(model):
            continue
        input_price = model.get("input_price_per_1k")
        output_price = model.get("output_price_per_1k")
        if (
            model.get("deprecated") is not True
            and input_price is not None
            and output_price is not None
        ):
            priced.append((input_price, output_price, model))
    if priced:
        best = min(priced, key=lambda item: (item[0], item[1]))
        return best[2]["id"], "price"
    for model in models:
        if model.get("default") is True and not _is_known_non_text(model):
            return model["id"], "recommended"
    for model in models:
        if model.get("text_capable") is True:
            return model["id"], "first-text"
    for model in models:
        if not _is_known_non_text(model):
            return model["id"], "first"
    return models[0]["id"], "first"


@lru_cache(maxsize=1)
def load_model_catalog() -> ModelCatalog:
    """Load the model catalog from models.json.

    The catalog is bundled with the package and contains metadata for all
    supported provider models. It is cached after the first load.

    Returns:
        ModelCatalog dictionary with version and providers.

    Raises:
        CatalogLoadError: If models.json cannot be loaded (missing or malformed).
    """
    try:
        with open(CATALOG_FILE) as f:
            return json.load(f)
    except FileNotFoundError:
        raise CatalogLoadError(
            f"Model catalog not found at {CATALOG_FILE}. The package may be corrupted."
        )
    except json.JSONDecodeError as e:
        raise CatalogLoadError(
            f"Model catalog is malformed: {e}. The package may be corrupted."
        )


def get_models_for_provider(provider_type: str) -> list[ModelInfo]:
    """Get all models for a specific provider type.

    Args:
        provider_type: Provider type (e.g., 'openai-api-key') or family.

    Returns:
        List of ModelInfo dictionaries for the provider.

    Raises:
        ProviderNotFoundError: If provider_type is not in the catalog.
    """
    from clawrium.core.providers.storage import provider_family

    catalog = load_model_catalog()
    # Catalog buckets are keyed by family, shared by every type in it.
    family = provider_family(provider_type)
    # Codex models are agent-scoped, not part of the generic catalog.
    if family == "codex":
        return []
    if family not in catalog["providers"]:
        valid_providers = ", ".join(sorted(catalog["providers"].keys()))
        raise ProviderNotFoundError(
            f"Provider '{provider_type}' not found. Valid providers: {valid_providers}"
        )
    return catalog["providers"][family]["models"]


def get_model_ids_for_provider(provider_type: str) -> list[str]:
    """Get just the model IDs for a provider (for backward compatibility).

    Args:
        provider_type: Provider type (e.g., 'openai', 'anthropic').

    Returns:
        List of model ID strings.

    Raises:
        ProviderNotFoundError: If provider_type is not in the catalog.
    """
    models = get_models_for_provider(provider_type)
    return [m["id"] for m in models]


def validate_model_id(provider_type: str, model_id: str) -> bool:
    """Check if a model ID is valid for a provider.

    Args:
        provider_type: Provider type (e.g., 'openai', 'anthropic').
        model_id: Model ID to validate.

    Returns:
        True if the model ID exists for the provider.

    Raises:
        ProviderNotFoundError: If provider_type is not in the catalog.
    """
    model_ids = get_model_ids_for_provider(provider_type)
    return model_id in model_ids


def search_models(
    query: str, provider_type: str | None = None, limit: int = 10
) -> list[ModelInfo]:
    """Fuzzy search for models across providers.

    Args:
        query: Search query string. Empty string returns no results.
        provider_type: Optional provider to limit search to.
        limit: Maximum number of results to return (must be positive).

    Returns:
        List of matching ModelInfo dictionaries, sorted by relevance.

    Raises:
        ProviderNotFoundError: If provider_type is specified but not in catalog.
    """
    if not query or limit <= 0:
        return []

    catalog = load_model_catalog()

    # Collect all models (or just from specified provider)
    all_models: list[ModelInfo] = []
    if provider_type:
        all_models = get_models_for_provider(provider_type)
    else:
        for provider_data in catalog["providers"].values():
            all_models.extend(provider_data["models"])

    if not all_models:
        return []

    # Create lookup by ID for result mapping
    model_by_id = {m["id"]: m for m in all_models}

    # Fuzzy search on model IDs
    matching_ids = list(fuzzyfinder(query, model_by_id.keys()))

    # Return full model info for matches
    return [model_by_id[mid] for mid in matching_ids[:limit]]


def get_catalog_providers() -> list[str]:
    """Get list of all provider types in the catalog.

    Returns:
        Sorted list of provider type strings.
    """
    catalog = load_model_catalog()
    return sorted(catalog["providers"].keys())


def get_model_count(provider_type: str | None = None) -> int:
    """Get total model count, optionally filtered by provider.

    Args:
        provider_type: Optional provider to count models for.

    Returns:
        Number of models.
    """
    catalog = load_model_catalog()
    if provider_type:
        if provider_type not in catalog["providers"]:
            return 0
        return len(catalog["providers"][provider_type]["models"])
    return sum(len(p["models"]) for p in catalog["providers"].values())
