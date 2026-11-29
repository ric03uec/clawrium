"""Unit tests for `clawrium.core.channels` — render helpers (#1076).

The storage-layer tests this file previously held targeted the old
`channels.json` + `channel:<name>` secret-key store. That store was
removed in #1076; the module now exposes only the openclaw channel
reshapers (`render_discord_channels`) + the per-type `config:`
schema.
"""

from __future__ import annotations

import pytest

from clawrium.core.channels import (
    CHANNEL_INTEGRATION_TYPES,
    channel_config_schema,
    render_discord_channels,
)
from clawrium.core.render import IntegrationInputs


def _make_discord(
    name: str = "mydiscord",
    *,
    allowed_users: tuple[str, ...] = (),
    allowed_guilds: tuple[str, ...] = (),
    allowed_channels: tuple[str, ...] = (),
) -> IntegrationInputs:
    return IntegrationInputs(
        name=name,
        type="discord",
        credentials=(("DISCORD_BOT_TOKEN", "tok"),),
        config=tuple(
            sorted(
                {
                    "allowed_users": list(allowed_users),
                    "allowed_guilds": list(allowed_guilds),
                    "allowed_channels": list(allowed_channels),
                }.items()
            )
        ),
    )


def test_channel_integration_types_only_discord_and_slack():
    assert CHANNEL_INTEGRATION_TYPES == frozenset({"discord", "slack"})


def test_channel_config_schema_discord():
    schema = channel_config_schema("discord")
    assert "allowed_users" in schema
    assert "allowed_guilds" in schema
    assert "allowed_channels" in schema
    assert "require_mention" in schema


def test_channel_config_schema_slack():
    schema = channel_config_schema("slack")
    assert "allowed_users" in schema
    assert "allowed_channels" in schema
    assert "home_channel" in schema


def test_channel_config_schema_rejects_unknown_type():
    with pytest.raises(ValueError):
        channel_config_schema("telegram")


def test_render_discord_channels_empty_returns_disabled_default():
    result = render_discord_channels(())
    assert result == {"enabled": False, "allowFrom": [], "guilds": {}}


def test_render_discord_channels_single_integration_reshapes_allowlist():
    integ = _make_discord(
        allowed_users=("111",),
        allowed_guilds=("g1",),
        allowed_channels=("c1", "c2"),
    )
    result = render_discord_channels((integ,))
    assert result["enabled"] is True
    assert result["allowFrom"] == ["111"]
    assert result["groupPolicy"] == "allowlist"
    assert result["guilds"] == {
        "g1": {
            "users": ["111"],
            "channels": {"c1": {}, "c2": {}},
        }
    }


def test_render_discord_channels_multiple_raises():
    first = _make_discord("a")
    second = _make_discord("b")
    with pytest.raises(ValueError, match="multiple discord integrations"):
        render_discord_channels((first, second))


def test_render_discord_channels_ignores_non_discord_types():
    github = IntegrationInputs(
        name="gh",
        type="github",
        credentials=(("GITHUB_TOKEN", "x"),),
    )
    result = render_discord_channels((github,))
    assert result == {"enabled": False, "allowFrom": [], "guilds": {}}
