"""Tests for the models.dev catalog refresh (no network access)."""

import json
from io import BytesIO

import pytest

from scripts import refresh_model_catalog
from scripts.refresh_model_catalog import transform_catalog, transform_model


def test_transform_metadata():
    chat = transform_model(
        {
            "id": "chat",
            "cost": {"input": 2.5, "output": 10},
            "limit": {"context": 1048576},
            "modalities": {"output": ["text"]},
            "status": "deprecated",
        },
        "openai",
    )
    assert chat["context_window"] == 1048576
    assert chat["input_price_per_1k"] == 0.0025
    assert chat["output_price_per_1k"] == 0.01
    assert chat["text_capable"] is True
    assert chat["deprecated"] is True
    active = transform_model({"id": "active", "status": "active"}, "openai")
    assert active["deprecated"] is False

    unknown = transform_model({"id": "unknown", "cost": {"input": 0}}, "openai")
    assert unknown["context_window"] == 0
    assert unknown["input_price_per_1k"] == 0
    assert "output_price_per_1k" not in unknown
    assert "text_capable" not in unknown
    assert "deprecated" not in unknown

    embedding = transform_model(
        {"id": "text-embedding-3", "modalities": {"output": ["text"]}}, "openai"
    )
    image = transform_model(
        {"id": "image", "modalities": {"output": ["text", "image"]}}, "openai"
    )
    assert embedding["text_capable"] is False
    assert image["text_capable"] is False


@pytest.mark.parametrize("price", [-1, True, float("inf"), float("nan"), "1", None])
def test_invalid_prices_are_omitted(price):
    result = transform_model({"id": "chat", "cost": {"input": price}}, "openai")
    assert "input_price_per_1k" not in result


def test_main_fetches_and_writes_preserving_buckets(tmp_path, monkeypatch):
    path = tmp_path / "models.json"
    buckets = {
        name: {"models": [{"id": name}]}
        for name in ("opencode", "opencode-go", "claude-oauth", "ollama")
    }
    path.write_text(json.dumps({"providers": buckets}))
    source = {
        "openai": {
            "models": {
                "chat": {
                    "id": "chat",
                    "cost": {"input": 2, "output": 4},
                    "limit": {"context": 32768},
                    "modalities": {"output": ["text"]},
                    "status": "deprecated",
                }
            }
        }
    }
    monkeypatch.setattr(refresh_model_catalog, "OUTPUT_PATH", path)
    monkeypatch.setattr(
        refresh_model_catalog,
        "urlopen",
        lambda request, timeout: BytesIO(json.dumps(source).encode()),
    )
    refresh_model_catalog.main()
    result = json.loads(path.read_text())["providers"]
    for name, bucket in buckets.items():
        assert result[name] == bucket
    model = result["openai"]["models"][0]
    assert model["context_window"] == 32768
    assert model["input_price_per_1k"] == 0.002
    assert model["output_price_per_1k"] == 0.004
    assert model["text_capable"] is True
    assert model["deprecated"] is True


def test_transition_aliases_and_free_models():
    from clawrium.core.providers.models import select_default_model

    existing = {
        "providers": {
            "claude-oauth": {"models": [{"id": "claude"}]},
            "opencode": {"models": []},
        }
    }
    source = {
        provider: {
            "models": {"free": {"id": "free", "cost": {"input": 0, "output": 0}}}
        }
        for provider in ("openai", "anthropic", "openrouter")
    }
    providers = transform_catalog(source, existing)["providers"]
    for old, new in (
        ("openai", "openai-api-key"),
        ("anthropic", "anthropic-api-key"),
        ("openrouter", "openrouter-api-key"),
        ("litellm", "vllm"),
        ("claude-oauth", "claude-code-oauth"),
        ("claude-oauth", "claude-code-api-key"),
    ):
        assert providers[new] == providers[old]
    assert providers["litellm"] == {"models": []}
    assert providers["opencode"] == existing["providers"]["opencode"]
    free = providers["openai-api-key"]["models"][0]
    assert free["input_price_per_1k"] == free["output_price_per_1k"] == 0
    assert select_default_model([free]) == ("free", "price")


def test_transition_alias_with_missing_source_is_omitted(capsys):
    existing = {"providers": {"claude-code-oauth": {"models": [{"id": "stale"}]}}}
    source = {"openai": {"models": {"m": {"id": "m"}}}}
    providers = transform_catalog(source, existing)["providers"]
    assert providers["openai-api-key"] == providers["openai"]
    for alias in ("anthropic-api-key", "claude-code-oauth", "claude-code-api-key"):
        assert alias not in providers
    assert providers["vllm"] == {"models": []}
    assert "skipping 'claude-code-oauth'" in capsys.readouterr().out


def test_preserves_unsourced_and_missing_buckets():
    existing = {
        "providers": {
            name: {"models": [{"id": name}]}
            for name in ("opencode", "opencode-go", "claude-oauth", "ollama", "zai")
        }
    }
    data = {"openai": {"models": {"chat": {"id": "chat"}}}}
    result = transform_catalog(data, existing)
    for name, bucket in existing["providers"].items():
        assert result["providers"][name] == bucket
    assert result["providers"]["openai"]["models"][0]["id"] == "chat"
