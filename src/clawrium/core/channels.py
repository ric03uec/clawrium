"""Render-layer helpers for openclaw channel integrations (#1076).

Channels (Discord, Slack) used to be a first-class storage domain with
their own CLI (`clawctl channel`) and on-disk store (`channels.json`).
Issue #1076 folded that user-facing surface into the integration domain:
operators now register `discord` or `slack` as integration types and
attach them via `clawctl agent integration attach`.

The on-disk state (`channels.json`, per-agent `channels[]` list,
`channel:<name>` secret namespace) is gone — the wipe-on-upgrade stance
is documented in the CHANGELOG. This module stays as the one place that
knows how to reshape attached `discord` / `slack` IntegrationInputs into
the nested TOML/JSON structure openclaw's daemon expects.

The only importer is `core/render.py` (the openclaw emitter). Nothing
else imports channels.py — `grep "from clawrium.core.channels"` should
return exactly one hit.
"""

from __future__ import annotations

from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from clawrium.core.render import IntegrationInputs

__all__ = [
    "CHANNEL_INTEGRATION_TYPES",
    "channel_config_schema",
    "render_discord_channels",
]


# The integration types this module reshapes. Kept here (not imported
# from `core.integrations`) so this module has no runtime dependency on
# the storage layer — it is a pure reshaper of IntegrationInputs tuples.
CHANNEL_INTEGRATION_TYPES: frozenset[str] = frozenset({"discord", "slack"})


# Per-channel-type allowed keys inside the integration record's
# `config:` sub-dict. The CLI create / edit paths use this to prompt
# for / validate operator-supplied values. Discord's `allowed_guilds`
# nests allowed_channels underneath each guild in the rendered output
# (see `render_discord_channels`), but the on-disk shape is flat.
_CHANNEL_CONFIG_SCHEMA: dict[str, dict] = {
    "discord": {
        "allowed_users": {
            "description": "Discord user IDs permitted to DM / @mention the bot",
            "type": "list[str]",
        },
        "allowed_guilds": {
            "description": "Discord guild (server) IDs the bot responds in",
            "type": "list[str]",
        },
        "allowed_channels": {
            "description": "Discord channel IDs the bot listens to inside every allowed guild",
            "type": "list[str]",
        },
        "require_mention": {
            "description": "Only respond when @-mentioned in a channel (default: true)",
            "type": "bool",
        },
    },
    "slack": {
        "allowed_users": {
            "description": "Slack user IDs permitted to DM the bot",
            "type": "list[str]",
        },
        "allowed_channels": {
            "description": "Slack channel IDs the bot listens to",
            "type": "list[str]",
        },
        "home_channel": {
            "description": "Default Slack channel for broadcast messages",
            "type": "str",
        },
        "require_mention": {
            "description": "Only respond when @-mentioned in a channel (default: true)",
            "type": "bool",
        },
    },
}


def channel_config_schema(integration_type: str) -> dict:
    """Return the per-type channel `config:` sub-dict shape.

    Raises `ValueError` on unknown types — the CLI gate validates
    membership against `CHANNEL_INTEGRATION_TYPES` before calling.
    """
    if integration_type not in _CHANNEL_CONFIG_SCHEMA:
        raise ValueError(
            f"channel_config_schema: unsupported integration type {integration_type!r}"
        )
    return dict(_CHANNEL_CONFIG_SCHEMA[integration_type])


def _config_of(integration: "IntegrationInputs") -> dict:
    """Return the integration's optional `config` dict.

    `IntegrationInputs.config` is a sorted tuple of (key, value) pairs
    (frozen dataclass) — this helper converts back to a dict for
    convenient `.get(...)` access. Falls back to an empty dict when the
    attribute is missing (older constructors) or malformed.
    """
    raw = getattr(integration, "config", None)
    if isinstance(raw, tuple):
        return dict(raw)
    if isinstance(raw, dict):
        return raw
    return {}


def render_discord_channels(
    integrations: tuple["IntegrationInputs", ...],
) -> dict:
    """Reshape attached `discord` integrations into the openclaw.json
    `channels.discord` sub-tree.

    Returns the dict openclaw's daemon expects:

    ```
    {
      "enabled": True,
      "allowFrom": [<user-id>, ...],
      "groupPolicy": "allowlist",
      "guilds": {
        "<guild-id>": {
          "users": [<user-id>, ...],
          "channels": {"<channel-id>": {}, ...},
        },
        ...
      }
    }
    ```

    When `integrations` is empty, returns the daemon's "disabled"
    default (`enabled: False`, empty allowFrom, empty guilds) — the
    caller writes this into the baseline so pre-attach bytes stay
    stable.

    Raises `ValueError` on anything but a 0- or 1-element tuple — the
    openclaw.json `channels.discord.*` block holds one allowlist; two
    attached discord integrations would last-write-win silently without
    this guard. The CLI-layer `OPENCLAW_ONLY_INTEGRATION_TYPES` gate +
    the new `SINGLETON_INTEGRATION_TYPES` entry for `discord` already
    reject the attach up front; this is defense-in-depth for render
    callers that construct `RenderInputs` directly (tests, future
    migrations).
    """
    channels = [i for i in integrations if i.type == "discord"]
    if len(channels) > 1:
        names = ", ".join(repr(c.name) for c in channels)
        raise ValueError(
            f"render_discord_channels: multiple discord integrations attached "
            f"({names}); openclaw.json holds one `channels.discord` allowlist"
        )
    if not channels:
        return {"enabled": False, "allowFrom": [], "guilds": {}}

    integration = channels[0]
    cfg = _config_of(integration)
    allowed_users = [str(u) for u in cfg.get("allowed_users", []) or []]
    allowed_guilds = [str(g) for g in cfg.get("allowed_guilds", []) or []]
    allowed_channels = [str(c) for c in cfg.get("allowed_channels", []) or []]

    # Reshape flat allowed_guilds[] + allowed_channels[] into the nested
    # {<guild>: {users: [...], channels: {<chan>: {}}}} structure openclaw
    # 2026.5.28+ expects. Mere presence under `channels` permits the
    # channel when groupPolicy is "allowlist"; `{"allow": true}` was
    # rejected as an additional property by that release.
    guilds_block: dict = {}
    for guild_id in allowed_guilds:
        guilds_block[guild_id] = {
            "users": list(allowed_users),
            "channels": {chan_id: {} for chan_id in allowed_channels},
        }

    return {
        "enabled": True,
        "allowFrom": allowed_users,
        "groupPolicy": "allowlist",
        "guilds": guilds_block,
    }


