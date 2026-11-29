"""Integration storage operations for Clawrium.

Integrations are external services that agents can connect to for
enhanced functionality (e.g., GitHub for code review, Atlassian (Jira +
Confluence) for project tracking and docs).
"""

import fcntl
import json
import os
import re
import tempfile
from contextlib import contextmanager
from typing import Callable

from clawrium.core.config import get_config_dir, init_config_dir

__all__ = [
    "INTEGRATIONS_FILE",
    "INTEGRATION_TYPES",
    "INTEGRATION_CATEGORIES",
    "types_in_category",
    "category_of_type",
    "load_integrations",
    "save_integrations",
    "add_integration",
    "get_integration",
    "update_integration",
    "remove_integration",
    "validate_integration_name",
    "validate_integration_type",
    "get_credentials_for_type",
    "get_integration_instance_key",
    "set_integration_credential",
    "get_integration_credentials",
    "remove_integration_credentials",
    "get_agent_integrations",
    "set_agent_integrations",
    "add_agent_integration",
    "remove_agent_integration",
    "find_agents_using_integration",
    "IntegrationsFileCorruptedError",
    "DuplicateIntegrationError",
    "InvalidIntegrationTypeError",
    "InvalidIntegrationNameError",
    "InvalidIntegrationCategoryError",
    "IntegrationInUseError",
    "IntegrationSingletonViolation",
    "IntegrationAgentTypeNotSupportedError",
    "SINGLETON_INTEGRATION_TYPES",
    "SLACK_INTEGRATION_TYPES",
    "OPENCLAW_ONLY_INTEGRATION_TYPES",
]

# Integration types that cannot be attached more than once per agent.
# Enforced atomically inside `add_agent_integration`'s update_host closure.
SINGLETON_INTEGRATION_TYPES = frozenset({"git", "discord", "slack"})

# Integration types whose rendered output is only supported for openclaw.
# Enforced inside `add_agent_integration`'s update_host closure so the
# check shares the `_hosts_lock` acquisition with the write. Issue #1076.
OPENCLAW_ONLY_INTEGRATION_TYPES = frozenset({"discord", "slack"})

# #846: slack-* integration types share a pinned MCP toolset slug
# (`slack`) and a matching CLI-time naming rule. Consumer today: the
# CLI create guard (`cli/clawctl/integration.py`). Kept at the core
# layer (not inline in the CLI) so a future third slack auth variant
# lands here in one edit.
#
# NOTE: `core/render.py` and `core/lifecycle_canonical.py` still have
# inline `("slack-user", "slack-cookie")` literals (4 sites in
# render.py; 3 per-agent-type frozensets in lifecycle_canonical.py).
# Those were intentionally left in place in the #846 diff — the
# lifecycle_canonical sets narrow per-agent-type, not by shared
# semantics, and the render.py literals sit inside branches that
# already spell the type by name. Broadening this constant into
# either module would be an unrelated refactor.
SLACK_INTEGRATION_TYPES = frozenset({"slack-user", "slack-cookie"})

INTEGRATIONS_FILE = "integrations.json"

# Integration name pattern: starts with letter, alphanumeric/underscore/hyphen, 1-64 chars
INTEGRATION_NAME_PATTERN = re.compile(r"^[a-zA-Z][a-zA-Z0-9_-]{0,63}$")

# First-class integration categories exposed in the CLI (`--category`
# filter, two-step `integration create` picker) and GUI (Category column,
# filter dropdown, two-step Add modal). Every entry in
# `INTEGRATION_TYPES` carries a `category` field drawn from this tuple;
# add here first when adding a new category. Order is the preferred
# display order.
INTEGRATION_CATEGORIES: tuple[str, ...] = (
    "channel",
    "vcs",
    "project",
    "search",
    "mcp",
    "identity",
)


class InvalidIntegrationCategoryError(Exception):
    """Raised when an unsupported category name is supplied."""


# Supported integration types with their credential requirements. The
# `category` field groups types for the CLI/GUI pickers and the
# `--category` filter; it carries no semantic weight on its own (no
# behavior branches on category value — see issue #1076).
INTEGRATION_TYPES: dict[str, dict] = {
    "github": {
        "category": "vcs",
        "description": "GitHub for code hosting, PRs, and issues",
        "credentials": [
            {
                "key": "GITHUB_TOKEN",
                "description": "Personal access token or fine-grained token",
                "required": True,
            },
        ],
    },
    "gitlab": {
        "category": "vcs",
        "description": "GitLab for code hosting, MRs, and issues",
        "credentials": [
            {
                "key": "GITLAB_TOKEN",
                "description": "Personal access token",
                "required": True,
            },
            {
                "key": "GITLAB_URL",
                "description": "GitLab instance URL (defaults to gitlab.com)",
                "required": False,
            },
        ],
    },
    "atlassian": {
        "category": "project",
        "description": "Atlassian Cloud (Jira + Confluence) via API token",
        "credentials": [
            {
                "key": "ATLASSIAN_URL",
                "description": "Atlassian instance URL (e.g., https://company.atlassian.net)",
                "required": True,
            },
            {
                "key": "ATLASSIAN_EMAIL",
                "description": "Account email for authentication",
                "required": True,
            },
            {
                "key": "ATLASSIAN_API_TOKEN",
                "description": "API token (create at https://id.atlassian.com/manage-profile/security/api-tokens)",
                "required": True,
            },
            {
                "key": "CONFLUENCE_SPACES_FILTER",
                "description": "Comma-separated Confluence space keys to filter (optional)",
                "required": False,
            },
            {
                "key": "JIRA_PROJECTS_FILTER",
                "description": "Comma-separated Jira project keys to filter (optional)",
                "required": False,
            },
        ],
    },
    "linear": {
        "category": "project",
        "description": "Linear for issue tracking and project management",
        "credentials": [
            {
                "key": "LINEAR_API_KEY",
                "description": "Linear API key",
                "required": True,
            },
        ],
    },
    "notion": {
        "category": "project",
        "description": "Notion for documentation and workspace management",
        "credentials": [
            {
                "key": "NOTION_API_KEY",
                "description": "Notion integration token",
                "required": True,
            },
        ],
    },
    "brave": {
        "category": "search",
        "description": "Brave Search API for web-search tooling",
        "credentials": [
            {
                "key": "BRAVE_API_KEY",
                "description": "Brave Search API subscription token (https://brave.com/search/api/)",
                "required": True,
            },
        ],
    },
    "slack-user": {
        "category": "mcp",
        "description": "Slack workspace (recommended: user OAuth token — xoxp)",
        "credentials": [
            {
                "key": "SLACK_MCP_XOXP_TOKEN",
                "description": "Slack user OAuth token (xoxp-...) — recommended path",
                "required": True,
            },
        ],
    },
    "slack-cookie": {
        "category": "mcp",
        "description": "Slack workspace via browser session cookies (xoxc + xoxd) — fragile fallback; abuse-detection prone",
        "credentials": [
            {
                "key": "SLACK_MCP_XOXC_TOKEN",
                "description": "Slack workspace token from browser session (xoxc-...)",
                "required": True,
            },
            {
                "key": "SLACK_MCP_XOXD_TOKEN",
                "description": "Slack `d` cookie value (xoxd-...) — rotates; expect breakage",
                "required": True,
            },
        ],
    },
    "git": {
        "category": "identity",
        "description": "Git commit identity and ~/.gitconfig defaults (forge-agnostic)",
        "credentials": [
            {
                "key": "GIT_USER_NAME",
                "description": "Commit author name (user.name)",
                "required": True,
            },
            {
                "key": "GIT_USER_EMAIL",
                "description": "Commit author email (user.email)",
                "required": True,
            },
            {
                "key": "GIT_INIT_DEFAULT_BRANCH",
                "description": "Default branch for new repos (init.defaultBranch)",
                "required": False,
            },
            {
                "key": "GIT_PULL_REBASE",
                "description": "Whether `git pull` rebases (pull.rebase: true/false)",
                "required": False,
            },
            {
                "key": "GIT_CORE_EDITOR",
                "description": "Editor for commit messages (core.editor)",
                "required": False,
            },
        ],
    },
    "discord": {
        "category": "channel",
        "description": "Discord bot for OpenClaw channel messaging",
        "credentials": [
            {
                "key": "DISCORD_BOT_TOKEN",
                "description": "Discord bot token (https://discord.com/developers/applications)",
                "required": True,
            },
        ],
    },
    "slack": {
        "category": "channel",
        "description": "Slack bot for OpenClaw channel messaging",
        "credentials": [
            {
                "key": "SLACK_BOT_TOKEN",
                "description": "Slack bot token (xoxb-...)",
                "required": True,
            },
            {
                "key": "SLACK_APP_TOKEN",
                "description": "Socket-mode app token (xapp-...) — optional",
                "required": False,
            },
        ],
    },
}


def types_in_category(category: str) -> list[str]:
    """Return the sorted list of integration type names in `category`.

    Raises `InvalidIntegrationCategoryError` on unknown category names so
    the CLI `--category <bogus>` surface fails loudly rather than
    silently returning an empty filter result.
    """
    if category not in INTEGRATION_CATEGORIES:
        valid = ", ".join(INTEGRATION_CATEGORIES)
        raise InvalidIntegrationCategoryError(
            f"Invalid category {category!r}. Valid categories: {valid}"
        )
    return sorted(
        t for t, cfg in INTEGRATION_TYPES.items() if cfg.get("category") == category
    )


def category_of_type(integration_type: str) -> str:
    """Return the category name for `integration_type`.

    Raises `InvalidIntegrationTypeError` on unknown types.
    """
    validate_integration_type(integration_type)
    return INTEGRATION_TYPES[integration_type].get("category", "")


class IntegrationsFileCorruptedError(Exception):
    """Raised when integrations.json cannot be parsed."""

    pass


class DuplicateIntegrationError(Exception):
    """Raised when trying to add an integration that already exists."""

    pass


class InvalidIntegrationTypeError(Exception):
    """Raised when an invalid integration type is specified."""

    pass


class InvalidIntegrationNameError(Exception):
    """Raised when an invalid integration name is specified."""

    pass


class IntegrationInUseError(Exception):
    """Raised when trying to remove an integration that is assigned to agents."""

    pass


class IntegrationSingletonViolation(Exception):
    """Raised when a singleton-typed integration (e.g. `git`) would be attached
    a second time to the same agent. Caught by the CLI to surface a remediation
    hint pointing at the existing integration."""

    def __init__(self, message: str, existing_name: str):
        super().__init__(message)
        self.existing_name = existing_name


class IntegrationAgentTypeNotSupportedError(Exception):
    """Raised when an integration type is attached to an unsupported agent
    type (e.g. channels — discord/slack — onto a non-openclaw agent).

    Mirrors the posture of the web-UI tunnel gating added in #1071: one
    rejection point, one-line error. The check is `type in
    OPENCLAW_ONLY_INTEGRATION_TYPES and agent_type != "openclaw"`."""


def validate_integration_name(name: str | None) -> None:
    """Validate integration name format.

    Args:
        name: Integration name to validate.

    Raises:
        InvalidIntegrationNameError: If name is None or doesn't match pattern.
    """
    if not isinstance(name, str):
        raise InvalidIntegrationNameError("Integration name must be a string")

    if not INTEGRATION_NAME_PATTERN.match(name):
        raise InvalidIntegrationNameError(
            f"Invalid integration name '{name}'. "
            "Must start with a letter, contain only alphanumeric characters, "
            "underscores, or hyphens, and be 1-64 characters long."
        )


def validate_integration_type(integration_type: str) -> None:
    """Validate integration type.

    Args:
        integration_type: Integration type to validate.

    Raises:
        InvalidIntegrationTypeError: If type is not in INTEGRATION_TYPES.
    """
    if integration_type not in INTEGRATION_TYPES:
        valid_types = ", ".join(sorted(INTEGRATION_TYPES.keys()))
        raise InvalidIntegrationTypeError(
            f"Invalid integration type '{integration_type}'. Valid types: {valid_types}"
        )


def get_credentials_for_type(integration_type: str) -> list[dict]:
    """Get required credentials for an integration type.

    Args:
        integration_type: Integration type to get credentials for.

    Returns:
        List of credential definitions.

    Raises:
        InvalidIntegrationTypeError: If type is not valid.
    """
    validate_integration_type(integration_type)
    return INTEGRATION_TYPES[integration_type]["credentials"]


# Integration credential storage using secrets module


def get_integration_instance_key(integration_name: str) -> str:
    """Generate secrets instance key for an integration.

    Args:
        integration_name: Name of the integration.

    Returns:
        Instance key in format "integration:{name}".
    """
    return f"integration:{integration_name}"


def set_integration_credential(
    integration_name: str, key: str, value: str, description: str = ""
) -> bool:
    """Store a credential for an integration securely.

    Uses the secrets module to store the credential.

    Args:
        integration_name: Name of the integration.
        key: Credential key (e.g., GITHUB_TOKEN).
        value: Credential value to store.
        description: Optional description for the credential.

    Returns:
        True if new secret created, False if existing secret updated.
    """
    from clawrium.core.secrets import set_instance_secret

    instance_key = get_integration_instance_key(integration_name)
    return set_instance_secret(
        instance_key,
        key,
        value,
        description=description or f"{key} for integration {integration_name}",
    )


def get_integration_credentials(integration_name: str) -> dict[str, str]:
    """Retrieve all credentials for an integration.

    Args:
        integration_name: Name of the integration.

    Returns:
        Dict mapping credential keys to their values.
    """
    from clawrium.core.secrets import get_instance_secrets

    instance_key = get_integration_instance_key(integration_name)
    secrets = get_instance_secrets(instance_key)
    # Filter out malformed entries that are missing "value" — mirrors the
    # defensive pattern in lifecycle.py; the broken entry stays in the
    # secrets file (manual cleanup) but does not crash legitimate callers.
    return {
        key: v
        for key, entry in secrets.items()
        if isinstance(entry, dict) and (v := entry.get("value")) is not None
    }


def remove_integration_credentials(integration_name: str) -> bool:
    """Remove all credentials for an integration.

    Args:
        integration_name: Name of the integration.

    Returns:
        True if any credentials were removed, False otherwise.
    """
    from clawrium.core.secrets import remove_instance_secrets

    instance_key = get_integration_instance_key(integration_name)
    return remove_instance_secrets(instance_key)


def load_integrations() -> list[dict]:
    """Load integrations from JSON file.

    Returns:
        List of integration dictionaries. Empty list if file doesn't exist.

    Raises:
        IntegrationsFileCorruptedError: If integrations.json exists but cannot be parsed.
    """
    integrations_path = get_config_dir() / INTEGRATIONS_FILE
    if not integrations_path.exists():
        return []

    try:
        with open(integrations_path) as f:
            data = json.load(f)
            if not isinstance(data, list):
                raise IntegrationsFileCorruptedError(
                    f"integrations.json is not a list: {integrations_path}"
                )
            if not all(isinstance(i, dict) for i in data):
                raise IntegrationsFileCorruptedError(
                    f"integrations.json contains invalid entries (expected list of objects): {integrations_path}"
                )
            return data
    except json.JSONDecodeError as e:
        raise IntegrationsFileCorruptedError(
            f"integrations.json is corrupted: {e}. "
            f"Backup the file and delete it to recover: {integrations_path}"
        ) from e


@contextmanager
def _integrations_lock():
    """Context manager for exclusive access to integrations.json.

    Uses fcntl.flock for advisory locking to prevent TOCTOU races
    when multiple processes try to modify integrations.json concurrently.
    """
    config_dir = init_config_dir()
    lock_path = config_dir / ".integrations.lock"

    # Create lock file if it doesn't exist
    lock_fd = os.open(str(lock_path), os.O_CREAT | os.O_RDWR, 0o600)
    try:
        fcntl.flock(lock_fd, fcntl.LOCK_EX)
        yield
    finally:
        fcntl.flock(lock_fd, fcntl.LOCK_UN)
        os.close(lock_fd)


def _save_integrations_atomic(integrations: list[dict], config_dir) -> None:
    """Internal: Write integrations atomically without acquiring lock.

    This function performs the atomic write (temp file + rename).
    Caller MUST hold the _integrations_lock().

    Args:
        integrations: List of integration dictionaries.
        config_dir: Path to config directory.
    """
    integrations_path = config_dir / INTEGRATIONS_FILE
    fd, tmp_path = tempfile.mkstemp(dir=config_dir, suffix=".tmp")
    try:
        # Set restrictive permissions on temp file before writing (survives rename)
        os.fchmod(fd, 0o600)
        with os.fdopen(fd, "w") as f:
            json.dump(integrations, f, indent=2)
        os.replace(tmp_path, integrations_path)
    except Exception:
        # Clean up temp file on failure
        try:
            os.unlink(tmp_path)
        except OSError:
            pass
        raise


def save_integrations(integrations: list[dict]) -> None:
    """Save integrations to JSON file atomically with file locking.

    Creates config directory if it doesn't exist.
    Uses atomic write (temp file + rename) to prevent data loss on crash.
    Uses fcntl.flock to prevent concurrent write races.

    Args:
        integrations: List of integration dictionaries to save.
    """
    # Ensure config directory exists
    config_dir = init_config_dir()

    with _integrations_lock():
        _save_integrations_atomic(integrations, config_dir)


def add_integration(integration: dict) -> None:
    """Add an integration to the registry atomically.

    Acquires exclusive lock for the entire load-modify-save operation
    to prevent TOCTOU races from concurrent add_integration calls.

    Args:
        integration: Integration dictionary to add. Must have 'name' and 'type' keys.

    Raises:
        DuplicateIntegrationError: If integration name already exists.
        InvalidIntegrationNameError: If integration name is invalid.
        InvalidIntegrationTypeError: If integration type is invalid.
    """
    name = integration.get("name")
    validate_integration_name(name)

    integration_type = integration.get("type")
    if integration_type:
        validate_integration_type(integration_type)

    with _integrations_lock():
        integrations = load_integrations()

        # Check for duplicate
        for existing in integrations:
            if existing.get("name") == name:
                raise DuplicateIntegrationError(f"Integration '{name}' already exists")

        # Stamp timestamps if the caller did not supply them. UTC ISO-8601
        # with second precision matches the provider record format and keeps
        # GUI summaries from showing None forever.
        from datetime import datetime, timezone

        now = datetime.now(timezone.utc).replace(microsecond=0).isoformat()
        integration.setdefault("created_at", now)
        integration.setdefault("updated_at", now)

        integrations.append(integration)

        # Save without re-acquiring lock
        config_dir = init_config_dir()
        _save_integrations_atomic(integrations, config_dir)


def get_integration(name: str) -> dict | None:
    """Get an integration by name.

    Args:
        name: Integration name to search for.

    Returns:
        Integration dictionary if found, None otherwise.
    """
    integrations = load_integrations()
    for integration in integrations:
        if integration.get("name") == name:
            return integration
    return None


def update_integration(name: str, updater: Callable[[dict], dict]) -> bool:
    """Atomically update an integration record.

    Acquires exclusive lock, loads integrations, applies updater function,
    and saves in a single atomic operation. Prevents TOCTOU races.

    Args:
        name: The name of the integration to update.
        updater: Function that takes integration dict and returns updated dict.

    Returns:
        True if integration was found and updated, False if not found.
    """
    with _integrations_lock():
        integrations = load_integrations()
        found = False
        for i, integration in enumerate(integrations):
            if integration.get("name") == name:
                integrations[i] = updater(integration)
                found = True
                break

        if found:
            # Save without re-acquiring lock (we already hold it)
            config_dir = init_config_dir()
            _save_integrations_atomic(integrations, config_dir)

        return found


def find_agents_using_integration(integration_name: str) -> list[tuple[str, str]]:
    """Find all agents that have a specific integration assigned.

    Args:
        integration_name: Name of the integration to search for.

    Returns:
        List of (hostname, agent_key) tuples for agents using this integration.
    """
    from clawrium.core.hosts import load_hosts

    hosts = load_hosts()
    results = []

    for host in hosts:
        hostname = host.get("hostname", "")
        agents = host.get("agents", {})

        for agent_key, agent_data in agents.items():
            if not isinstance(agent_data, dict):
                continue

            # Check dedicated 'integrations' field
            integrations = agent_data.get("integrations", [])
            if isinstance(integrations, list) and integration_name in integrations:
                results.append((hostname, agent_key))

    return results


def remove_integration(name: str, force: bool = False) -> bool:
    """Remove an integration by name atomically.

    Acquires exclusive lock for the entire load-modify-save operation
    to prevent TOCTOU races from concurrent remove_integration calls.
    Also removes all stored credentials for the integration.

    By default, refuses to remove integrations that are assigned to agents.
    Use force=True to remove the integration anyway (leaves dangling refs).

    Args:
        name: The integration name to remove.
        force: If True, remove even if assigned to agents.

    Returns:
        True if integration was found and removed, False otherwise.

    Raises:
        IntegrationInUseError: If integration is assigned to agents and force=False.
    """
    with _integrations_lock():
        # Check if integration is in use INSIDE lock to prevent TOCTOU race
        # where concurrent add_agent_integration could assign between check and delete
        if not force:
            agents_using = find_agents_using_integration(name)
            if agents_using:
                agent_list = ", ".join(f"{h}:{a}" for h, a in agents_using[:3])
                if len(agents_using) > 3:
                    agent_list += f" and {len(agents_using) - 3} more"
                raise IntegrationInUseError(
                    f"Integration '{name}' is assigned to agents: {agent_list}. "
                    "Remove from agents first or use force=True."
                )

        integrations = load_integrations()
        filtered = [i for i in integrations if i.get("name") != name]

        if len(filtered) == len(integrations):
            # No integration was removed
            return False

        # Remove credentials BEFORE the JSON record so a crash between the
        # two steps cannot orphan secrets that a future same-name integration
        # would silently inherit. Secrets has its own internal lock; if
        # credential cleanup fails, the integrations.json record is still
        # present (recoverable) rather than being silently disconnected.
        remove_integration_credentials(name)

        # Save without re-acquiring lock
        config_dir = init_config_dir()
        _save_integrations_atomic(filtered, config_dir)

    return True


# Agent integration assignment functions


def get_agent_integrations(host: str, agent_key: str) -> list[str]:
    """Get list of integrations assigned to an agent.

    Integrations are stored in a dedicated field (agent.integrations) to avoid
    conflicts with agent.config which is managed by configure_agent.

    Args:
        host: Hostname or alias.
        agent_key: Agent instance key (e.g., 'clever-einstein'), not agent type.

    Returns:
        List of integration names assigned to the agent.
    """
    from clawrium.core.hosts import get_host

    host_data = get_host(host)
    if not host_data:
        return []

    agents = host_data.get("agents", {})
    if agent_key not in agents:
        return []

    agent_data = agents[agent_key]
    if not isinstance(agent_data, dict):
        return []

    # Use dedicated 'integrations' field (not inside 'config')
    integrations = agent_data.get("integrations", [])

    if not isinstance(integrations, list):
        return []

    return integrations


def set_agent_integrations(host: str, agent_key: str, integrations: list[str]) -> bool:
    """Set the list of integrations assigned to an agent.

    Integrations are stored in a dedicated field (agent.integrations) to avoid
    conflicts with agent.config which is managed by configure_agent.

    Args:
        host: Hostname or alias.
        agent_key: Agent instance key (e.g., 'clever-einstein'), not agent type.
        integrations: List of integration names to assign.

    Returns:
        True if update succeeded, False otherwise.
    """
    from clawrium.core.hosts import get_host, update_host

    host_data = get_host(host)
    if not host_data:
        return False

    hostname = host_data["hostname"]

    def updater(h: dict) -> dict:
        agents = h.get("agents", {})
        if agent_key not in agents:
            return h

        agent_data = agents[agent_key]
        if not isinstance(agent_data, dict):
            return h

        # Use dedicated 'integrations' field (not inside 'config')
        agent_data["integrations"] = integrations
        return h

    return update_host(hostname, updater)


def add_agent_integration(host: str, claw_name: str, integration_name: str) -> bool:
    """Add an integration to an agent atomically.

    Performs read-modify-write within a single update_host call to prevent
    TOCTOU races from concurrent operations.

    Integrations are stored in a dedicated field (agent.integrations) to avoid
    conflicts with agent.config which is managed by configure_agent.

    Args:
        host: Hostname or alias.
        claw_name: Agent instance name.
        integration_name: Name of integration to add.

    Returns:
        True if integration was added, False if already exists or update failed.
    """
    from clawrium.core.hosts import get_host, update_host

    host_data = get_host(host)
    if not host_data:
        return False

    hostname = host_data["hostname"]
    added = False
    singleton_conflict: list[str] = []  # list-as-cell so closure can write

    # Cache the integration map once outside the closure — repeated
    # load_integrations() inside the closure would hit disk under lock for
    # every assigned integration on the agent.
    target_type = None
    if integration_name:
        target = next(
            (i for i in load_integrations() if i.get("name") == integration_name),
            None,
        )
        target_type = (target or {}).get("type")

    # OpenClaw-only gate (#1076): channels — `discord` / `slack` — are
    # only supported on openclaw. Rejected pre-lock so the error message
    # points at the actual agent type the operator is attaching to;
    # mirrors the web-UI tunnel gate from #1071.
    if target_type in OPENCLAW_ONLY_INTEGRATION_TYPES:
        agents_map = host_data.get("agents", {}) or {}
        agent_record = agents_map.get(claw_name) or {}
        agent_type = agent_record.get("type") or agent_record.get("agent_type") or ""
        if agent_type and agent_type != "openclaw":
            raise IntegrationAgentTypeNotSupportedError(
                f"channels are OpenClaw-only (agent {claw_name!r} is {agent_type!r})"
            )

    def updater(h: dict) -> dict:
        nonlocal added
        agents = h.get("agents", {})
        if claw_name not in agents:
            return h

        agent_data = agents[claw_name]
        if not isinstance(agent_data, dict):
            return h

        # Use dedicated 'integrations' field (not inside 'config')
        current = agent_data.get("integrations", [])
        if not isinstance(current, list):
            current = []

        if integration_name in current:
            return h  # Already exists — idempotent, not a singleton conflict

        # Singleton enforcement: types in SINGLETON_INTEGRATION_TYPES may not be
        # attached more than once per agent. Executed inside the update_host
        # closure so the check shares the `_hosts_lock` acquisition with the
        # write — closes the TOCTOU window a CLI-layer guard could not.
        if target_type in SINGLETON_INTEGRATION_TYPES:
            integ_map = {i.get("name"): i for i in load_integrations()}
            for other_name in current:
                other = integ_map.get(other_name) or {}
                if other.get("type") == target_type:
                    singleton_conflict.append(other_name)
                    return h  # No-op; caller raises IntegrationSingletonViolation

        current.append(integration_name)
        agent_data["integrations"] = current
        added = True
        return h

    update_host(hostname, updater)

    if singleton_conflict:
        raise IntegrationSingletonViolation(
            f"Agent '{claw_name}' already has a {target_type} integration assigned "
            f"('{singleton_conflict[0]}'). Only one {target_type} integration per agent is supported.",
            existing_name=singleton_conflict[0],
        )

    return added


def remove_agent_integration(host: str, claw_name: str, integration_name: str) -> bool:
    """Remove an integration from an agent atomically.

    Performs read-modify-write within a single update_host call to prevent
    TOCTOU races from concurrent operations.

    Integrations are stored in a dedicated field (agent.integrations) to avoid
    conflicts with agent.config which is managed by configure_agent.

    Args:
        host: Hostname or alias.
        claw_name: Agent instance name.
        integration_name: Name of integration to remove.

    Returns:
        True if integration was removed, False if not found or update failed.
    """
    from clawrium.core.hosts import get_host, update_host

    host_data = get_host(host)
    if not host_data:
        return False

    hostname = host_data["hostname"]
    removed = False

    def updater(h: dict) -> dict:
        nonlocal removed
        agents = h.get("agents", {})
        if claw_name not in agents:
            return h

        agent_data = agents[claw_name]
        if not isinstance(agent_data, dict):
            return h

        # Use dedicated 'integrations' field (not inside 'config')
        current = agent_data.get("integrations", [])
        if not isinstance(current, list):
            return h

        if integration_name not in current:
            return h  # Not found

        current.remove(integration_name)
        agent_data["integrations"] = current
        removed = True
        return h

    update_host(hostname, updater)
    return removed
