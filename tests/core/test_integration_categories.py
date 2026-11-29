"""Tests for integration categories + OpenClaw-only channel gate (#1076)."""

from __future__ import annotations

import pytest

from clawrium.core.integrations import (
    INTEGRATION_CATEGORIES,
    INTEGRATION_TYPES,
    IntegrationAgentTypeNotSupportedError,
    InvalidIntegrationCategoryError,
    InvalidIntegrationTypeError,
    OPENCLAW_ONLY_INTEGRATION_TYPES,
    add_agent_integration,
    add_integration,
    category_of_type,
    types_in_category,
)


def test_all_categories_have_types():
    """Every declared category must have at least one type assigned.

    Prevents a category being declared in INTEGRATION_CATEGORIES but
    silently empty — the GUI picker would show an empty dropdown and
    the CLI `--category <cat>` filter would return nothing without any
    error.
    """
    for cat in INTEGRATION_CATEGORIES:
        assert types_in_category(cat), f"category {cat!r} has no types"


def test_all_types_have_a_declared_category():
    for type_name, spec in INTEGRATION_TYPES.items():
        cat = spec.get("category")
        assert cat in INTEGRATION_CATEGORIES, (
            f"type {type_name!r} has invalid category {cat!r}"
        )


def test_channel_category_contains_discord_and_slack():
    assert types_in_category("channel") == ["discord", "slack"]


def test_mcp_category_contains_slack_user_and_slack_cookie():
    # Distinct from the `channel` category: slack-user / slack-cookie
    # are the Slack *MCP toolset* integrations, not channel messaging.
    assert "slack-user" in types_in_category("mcp")
    assert "slack-cookie" in types_in_category("mcp")
    # And the channel-messaging `slack` type MUST NOT leak here.
    assert "slack" not in types_in_category("mcp")


def test_category_of_type_round_trip():
    for cat in INTEGRATION_CATEGORIES:
        for type_name in types_in_category(cat):
            assert category_of_type(type_name) == cat


def test_types_in_category_rejects_invalid_category():
    with pytest.raises(InvalidIntegrationCategoryError):
        types_in_category("not-a-real-category")


def test_category_of_type_rejects_invalid_type():
    with pytest.raises(InvalidIntegrationTypeError):
        category_of_type("not-a-real-type")


def test_openclaw_only_integration_types_covers_channel_types():
    assert OPENCLAW_ONLY_INTEGRATION_TYPES == frozenset({"discord", "slack"})


@pytest.fixture
def tmp_config_env(tmp_path, monkeypatch):
    """Isolate config dirs so tests do not touch the operator's real state."""
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path))
    (tmp_path / "clawrium").mkdir()
    return tmp_path


def _write_hosts(tmp_path, agents: dict) -> None:
    """Materialize a minimal hosts.json for the gate test.

    The gate reads `host.agents.<name>.{type|agent_type}` to decide
    whether the attach is OpenClaw-only.
    """
    import json

    path = tmp_path / "clawrium" / "hosts.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps(
            [
                {
                    "hostname": "testhost",
                    "alias": "testhost",
                    "user": "xclm",
                    "key_id": "testkey",
                    "agents": agents,
                }
            ]
        )
    )


def test_attach_discord_to_openclaw_is_allowed(tmp_config_env):
    _write_hosts(
        tmp_config_env,
        {"myopenclaw": {"type": "openclaw", "agent_name": "myopenclaw"}},
    )
    add_integration({"name": "mydiscord", "type": "discord"})
    added = add_agent_integration("testhost", "myopenclaw", "mydiscord")
    assert added is True


def test_attach_discord_to_zeroclaw_is_rejected(tmp_config_env):
    _write_hosts(
        tmp_config_env,
        {"myzero": {"type": "zeroclaw", "agent_name": "myzero"}},
    )
    add_integration({"name": "mydiscord", "type": "discord"})
    with pytest.raises(IntegrationAgentTypeNotSupportedError, match="OpenClaw-only"):
        add_agent_integration("testhost", "myzero", "mydiscord")


def test_attach_slack_channel_to_hermes_is_rejected(tmp_config_env):
    _write_hosts(
        tmp_config_env,
        {"myhermes": {"type": "hermes", "agent_name": "myhermes"}},
    )
    add_integration({"name": "myslack", "type": "slack"})
    with pytest.raises(IntegrationAgentTypeNotSupportedError, match="OpenClaw-only"):
        add_agent_integration("testhost", "myhermes", "myslack")
