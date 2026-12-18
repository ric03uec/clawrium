"""Tests for `clawctl provider registry` CRUD verbs.

The fleet_dir fixture isolates `XDG_CONFIG_HOME` so providers.json,
secrets.json, and hosts.json live inside a tmp directory.
"""

from __future__ import annotations

import json
from unittest.mock import patch

import pytest
from typer.testing import CliRunner

from clawrium.cli import app
from clawrium.core.providers.storage import (
    get_provider,
    get_provider_api_key,
    get_provider_aws_credentials,
)

runner = CliRunner()


def _mock_litellm_probe():
    """Patch `fetch_litellm_models` so create/edit don't hit the network.

    Returns a `with`-context patch. The mock returns a single fake model
    id so the `available_models` field gets populated like a real probe.
    """
    return patch(
        "clawrium.cli.clawctl.provider.fetch_litellm_models",
        return_value=["writer"],
    )


def test_create_anthropic_with_api_key(fleet_dir, stdin_not_tty) -> None:
    result = runner.invoke(
        app,
        [
            "provider",
            "registry",
            "create",
            "my-anthropic",
            "--type",
            "anthropic-api-key",
            "--model",
            "claude-opus-4-20250514",
            "--api-key",
            "sk-test-abc",
        ],
    )
    assert result.exit_code == 0, result.output
    assert "provider/my-anthropic" in result.output
    assert "created" in result.output


def test_create_requires_api_key_on_non_tty(fleet_dir, stdin_not_tty) -> None:
    result = runner.invoke(
        app,
        ["provider", "registry", "create", "p", "--type", "anthropic-api-key"],
    )
    assert result.exit_code != 0
    assert "missing required flag --api-key" in result.output


def test_create_api_key_stdin_reads_value(fleet_dir, stdin_not_tty) -> None:
    result = runner.invoke(
        app,
        [
            "provider",
            "registry",
            "create",
            "stdin-anthropic",
            "--type",
            "anthropic-api-key",
            "--api-key-stdin",
        ],
        input="sk-piped-key\n",
    )
    assert result.exit_code == 0, result.output


def test_create_duplicate_fails(fleet_dir, stdin_not_tty) -> None:
    runner.invoke(
        app,
        [
            "provider",
            "registry",
            "create",
            "dup",
            "--type",
            "anthropic-api-key",
            "--api-key",
            "sk-x",
        ],
    )
    result = runner.invoke(
        app,
        [
            "provider",
            "registry",
            "create",
            "dup",
            "--type",
            "anthropic-api-key",
            "--api-key",
            "sk-x",
        ],
    )
    assert result.exit_code != 0
    assert "already exists" in result.output


@pytest.mark.parametrize(
    ("flag", "value", "message"),
    [
        ("--ollama-url", "http://localhost:11434", "--ollama-url only valid for ollama providers"),
        ("--litellm-url", "http://localhost:4000", "--litellm-url only valid for vllm providers"),
    ],
)
def test_create_bedrock_rejects_incompatible_endpoint_options(
    fleet_dir, stdin_not_tty, flag, value, message
) -> None:
    result = runner.invoke(
        app,
        ["provider", "registry", "create", "bedrock", "--type", "bedrock-access-keys", flag, value],
    )
    assert result.exit_code != 0
    assert message in result.output
    assert get_provider("bedrock") is None


def test_create_bedrock_with_aws_triplet(fleet_dir, stdin_not_tty) -> None:
    result = runner.invoke(
        app,
        [
            "provider",
            "registry",
            "create",
            "my-bedrock",
            "--type",
            "bedrock-access-keys",
            "--access-key",
            "AKIA",
            "--secret-key",
            "secret",
            "--region",
            "us-west-2",
        ],
    )
    assert result.exit_code == 0, result.output


def test_create_bedrock_sso_stores_only_nonsecret_profile_metadata(fleet_dir, stdin_not_tty) -> None:
    result = runner.invoke(
        app,
        [
            "provider", "registry", "create", "pi-bedrock", "--type", "bedrock-sso",
            "--model", "anthropic.claude-3-haiku-20240307-v1:0", "--region", "us-east-1",
            "--sso-profile", "pi-bedrock", "--sso-start-url", "https://company.awsapps.com/start",
            "--sso-region", "us-east-1", "--sso-account-id", "123456789012",
            "--sso-role-name", "BedrockPiRole",
        ],
    )
    assert result.exit_code == 0, result.output
    provider = get_provider("pi-bedrock")
    assert provider["type"] == "bedrock-sso"
    assert "credential_source" not in provider
    assert provider["aws_profile"] == "pi-bedrock"
    assert "access_key" not in str(provider).lower()
    assert "secret" not in str(provider).lower()


@pytest.mark.parametrize(
    ("credential_flags",),
    [
        (["--access-key", "AKIA-SHOULD-NOT-PERSIST"],),
        (["--secret-key", "SECRET-SHOULD-NOT-PERSIST"],),
        (["--access-key", "AKIA-SHOULD-NOT-PERSIST", "--secret-key", "SECRET-SHOULD-NOT-PERSIST"],),
    ],
)
def test_create_bedrock_sso_rejects_static_keys_without_persisting_them(
    fleet_dir, stdin_not_tty, credential_flags
) -> None:
    name = "mixed-sso"
    result = runner.invoke(
        app,
        [
            "provider", "registry", "create", name, "--type", "bedrock-sso",
            "--model", "anthropic.claude-3-haiku-20240307-v1:0", "--region", "us-east-1",
            "--sso-profile", "pi-bedrock", "--sso-start-url", "https://company.awsapps.com/start",
            "--sso-region", "us-east-1", "--sso-account-id", "123456789012",
            "--sso-role-name", "BedrockPiRole", *credential_flags,
        ],
    )
    assert result.exit_code != 0
    assert "cannot combine static AWS keys with AWS Identity Center SSO" in result.output
    assert "AKIA-SHOULD-NOT-PERSIST" not in result.output
    assert "SECRET-SHOULD-NOT-PERSIST" not in result.output
    assert get_provider(name) is None
    assert get_provider_aws_credentials(name) == (None, None)


@pytest.mark.parametrize(
    "credential_flags",
    [
        ["--api-key", "API-KEY-SHOULD-NOT-PERSIST"],
        ["--api-key-stdin"],
    ],
)
def test_create_bedrock_sso_rejects_api_keys_without_persisting_them(
    fleet_dir, stdin_not_tty, credential_flags
) -> None:
    name = "mixed-sso-api"
    result = runner.invoke(
        app,
        [
            "provider", "registry", "create", name, "--type", "bedrock-sso",
            "--model", "anthropic.claude-3-haiku-20240307-v1:0", "--region", "us-east-1",
            "--sso-profile", "pi-bedrock", "--sso-start-url", "https://company.awsapps.com/start",
            "--sso-region", "us-east-1", "--sso-account-id", "123456789012",
            "--sso-role-name", "BedrockPiRole", *credential_flags,
        ],
        input="API-KEY-SHOULD-NOT-PERSIST\n",
    )
    assert result.exit_code != 0
    assert "cannot combine API keys with AWS Identity Center SSO" in result.output
    assert "API-KEY-SHOULD-NOT-PERSIST" not in result.output
    assert get_provider(name) is None
    assert get_provider_api_key(name) is None


@pytest.mark.parametrize(
    "credential_flags",
    [
        ["--api-key", "API-KEY-SHOULD-NOT-PERSIST"],
        ["--api-key-stdin"],
    ],
)
def test_edit_bedrock_sso_rejects_api_keys_without_persisting_them(
    fleet_dir, stdin_not_tty, credential_flags
) -> None:
    name = "sso-edit-api"
    created = runner.invoke(
        app,
        [
            "provider", "registry", "create", name, "--type", "bedrock-sso",
            "--model", "anthropic.claude-3-haiku-20240307-v1:0", "--region", "us-east-1",
            "--sso-profile", "pi-bedrock", "--sso-start-url", "https://company.awsapps.com/start",
            "--sso-region", "us-east-1", "--sso-account-id", "123456789012",
            "--sso-role-name", "BedrockPiRole",
        ],
    )
    assert created.exit_code == 0, created.output
    result = runner.invoke(
        app,
        ["provider", "registry", "edit", name, *credential_flags],
        input="API-KEY-SHOULD-NOT-PERSIST\n",
    )
    assert result.exit_code != 0
    assert "cannot combine API keys with AWS Identity Center SSO" in result.output
    assert "API-KEY-SHOULD-NOT-PERSIST" not in result.output
    assert get_provider_api_key(name) is None


def test_create_bedrock_sso_rejects_mixed_api_and_static_credentials(
    fleet_dir, stdin_not_tty
) -> None:
    name = "mixed-sso-all"
    result = runner.invoke(
        app,
        [
            "provider", "registry", "create", name, "--type", "bedrock-sso",
            "--model", "anthropic.claude-3-haiku-20240307-v1:0", "--region", "us-east-1",
            "--sso-profile", "pi-bedrock", "--sso-start-url", "https://company.awsapps.com/start",
            "--sso-region", "us-east-1", "--sso-account-id", "123456789012",
            "--sso-role-name", "BedrockPiRole", "--api-key", "API-KEY-SHOULD-NOT-PERSIST",
            "--access-key", "AKIA-SHOULD-NOT-PERSIST", "--secret-key", "SECRET-SHOULD-NOT-PERSIST",
        ],
    )
    assert result.exit_code != 0
    assert get_provider(name) is None
    assert get_provider_api_key(name) is None
    assert get_provider_aws_credentials(name) == (None, None)


def test_edit_bedrock_sso_rejects_static_keys(fleet_dir, stdin_not_tty) -> None:
    name = "sso-edit"
    result = runner.invoke(
        app,
        [
            "provider", "registry", "create", name, "--type", "bedrock-sso",
            "--model", "anthropic.claude-3-haiku-20240307-v1:0", "--region", "us-east-1",
            "--sso-profile", "pi-bedrock", "--sso-start-url", "https://company.awsapps.com/start",
            "--sso-region", "us-east-1", "--sso-account-id", "123456789012",
            "--sso-role-name", "BedrockPiRole",
        ],
    )
    assert result.exit_code == 0, result.output
    result = runner.invoke(
        app,
        ["provider", "registry", "edit", name, "--access-key", "AKIA-SHOULD-NOT-PERSIST", "--secret-key", "SECRET-SHOULD-NOT-PERSIST"],
    )
    assert result.exit_code != 0
    assert "cannot combine static AWS keys with AWS Identity Center SSO" in result.output
    assert "AKIA-SHOULD-NOT-PERSIST" not in result.output
    assert "SECRET-SHOULD-NOT-PERSIST" not in result.output
    assert get_provider_aws_credentials(name) == (None, None)


@pytest.mark.parametrize("api_flags", [["--api-key", "API-KEY-SHOULD-NOT-PERSIST"], ["--api-key-stdin"]])
def test_create_static_bedrock_rejects_api_key_without_persisting_it(
    fleet_dir, stdin_not_tty, api_flags
) -> None:
    name = "static-mixed-api"
    result = runner.invoke(
        app,
        ["provider", "registry", "create", name, "--type", "bedrock-access-keys", "--access-key", "AKIA", "--secret-key", "secret", *api_flags],
        input="API-KEY-SHOULD-NOT-PERSIST\n",
    )
    assert result.exit_code != 0
    assert "--api-key/--api-key-stdin are not valid for bedrock providers" in result.output
    assert get_provider(name) is None
    assert get_provider_api_key(name) is None
    assert get_provider_aws_credentials(name) == (None, None)


def test_create_bedrock_missing_access_key_fails(fleet_dir, stdin_not_tty) -> None:
    result = runner.invoke(
        app,
        [
            "provider",
            "registry",
            "create",
            "no-creds",
            "--type",
            "bedrock-access-keys",
            "--secret-key",
            "secret",
        ],
    )
    assert result.exit_code != 0
    assert "missing required flag --access-key" in result.output


def test_get_lists_providers(fleet_dir, stdin_not_tty) -> None:
    runner.invoke(
        app,
        [
            "provider",
            "registry",
            "create",
            "p1",
            "--type",
            "anthropic-api-key",
            "--api-key",
            "k",
        ],
    )
    result = runner.invoke(app, ["provider", "registry", "get"])
    assert result.exit_code == 0, result.output
    assert "p1" in result.output
    assert "anthropic" in result.output


def test_get_json_emits_array(fleet_dir, stdin_not_tty) -> None:
    runner.invoke(
        app,
        [
            "provider",
            "registry",
            "create",
            "jp",
            "--type",
            "anthropic-api-key",
            "--api-key",
            "k",
        ],
    )
    result = runner.invoke(app, ["provider", "registry", "get", "-o", "json"])
    assert result.exit_code == 0
    data = json.loads(result.output)
    assert isinstance(data, list)
    assert any(p["name"] == "jp" for p in data)


def test_get_name_format(fleet_dir, stdin_not_tty) -> None:
    runner.invoke(
        app,
        [
            "provider",
            "registry",
            "create",
            "n1",
            "--type",
            "anthropic-api-key",
            "--api-key",
            "k",
        ],
    )
    result = runner.invoke(app, ["provider", "registry", "get", "-o", "name"])
    assert result.exit_code == 0
    assert "provider/n1" in result.output


def test_get_types_lists_catalog(fleet_dir, stdin_not_tty) -> None:
    result = runner.invoke(app, ["provider", "registry", "get", "--types"])
    assert result.exit_code == 0
    # PROVIDER_MODELS has at least anthropic + openai + ollama
    assert "anthropic" in result.output
    assert "ollama" in result.output


def test_get_types_visibly_lists_claude_oauth(fleet_dir, stdin_not_tty) -> None:
    result = runner.invoke(
        app, ["provider", "registry", "get", "--types", "-o", "json"]
    )

    assert result.exit_code == 0, result.output
    rows = json.loads(result.output)
    oauth = next(row for row in rows if row["name"] == "claude-code-oauth")
    assert oauth == {
        "kind": "provider-type",
        "name": "claude-code-oauth",
        "endpoint": "",
        "model_count": 0,
    }


def test_create_claude_oauth_has_no_provider_scoped_credential(
    fleet_dir, stdin_not_tty
) -> None:
    result = runner.invoke(
        app,
        [
            "provider",
            "registry",
            "create",
            "local-claude-oauth",
            "--type",
            "claude-code-oauth",
        ],
    )

    assert result.exit_code == 0, result.output
    record = get_provider("local-claude-oauth")
    assert record is not None
    assert set(record) == {"name", "type", "created_at", "updated_at"}
    assert record["name"] == "local-claude-oauth"
    assert record["type"] == "claude-code-oauth"
    described = runner.invoke(
        app, ["provider", "registry", "describe", "local-claude-oauth"]
    )
    assert described.exit_code == 0, described.output
    assert "Credentials:  n/a" in described.output


def test_create_pi_codex_selection_requires_pinned_model_and_no_api_key(
    fleet_dir, stdin_not_tty
) -> None:
    valid = runner.invoke(
        app,
        [
            "provider",
            "registry",
            "create",
            "pi-codex",
            "--type",
            "codex-oauth",
            "--model",
            "gpt-5.5",
        ],
    )
    assert valid.exit_code == 0, valid.output
    assert get_provider("pi-codex") is not None
    assert get_provider("pi-codex")["default_model"] == "gpt-5.5"
    alternate = runner.invoke(
        app,
        [
            "provider",
            "registry",
            "create",
            "pi-codex-mini",
            "--type",
            "codex-oauth",
            "--model",
            "gpt-5.1-codex-mini",
        ],
    )
    assert alternate.exit_code == 0, alternate.output
    assert get_provider("pi-codex-mini")["default_model"] == "gpt-5.1-codex-mini"

    key = runner.invoke(
        app,
        [
            "provider",
            "registry",
            "create",
            "pi-codex-key",
            "--type",
            "codex-oauth",
            "--model",
            "gpt-5.5",
            "--api-key",
            "must-not-be-stored",
        ],
    )
    assert key.exit_code != 0
    assert "do not accept provider-scoped credentials" in key.output
    assert "must-not-be-stored" not in key.output


def test_describe_unknown_fails(fleet_dir, stdin_not_tty) -> None:
    result = runner.invoke(app, ["provider", "registry", "describe", "missing"])
    assert result.exit_code != 0
    assert "not found" in result.output


def test_describe_known(fleet_dir, stdin_not_tty) -> None:
    runner.invoke(
        app,
        [
            "provider",
            "registry",
            "create",
            "d1",
            "--type",
            "anthropic-api-key",
            "--api-key",
            "k",
        ],
    )
    result = runner.invoke(app, ["provider", "registry", "describe", "d1"])
    assert result.exit_code == 0
    assert "Name:" in result.output
    assert "d1" in result.output
    assert "anthropic" in result.output


def test_edit_model(fleet_dir, stdin_not_tty) -> None:
    runner.invoke(
        app,
        [
            "provider",
            "registry",
            "create",
            "e1",
            "--type",
            "anthropic-api-key",
            "--model",
            "old-model",
            "--api-key",
            "k",
        ],
    )
    result = runner.invoke(
        app,
        ["provider", "registry", "edit", "e1", "--model", "new-model"],
    )
    assert result.exit_code == 0, result.output
    desc = runner.invoke(app, ["provider", "registry", "describe", "e1", "-o", "json"])
    data = json.loads(desc.output)
    assert data[0]["model"] == "new-model"


def test_edit_no_args_fails(fleet_dir, stdin_not_tty) -> None:
    runner.invoke(
        app,
        [
            "provider",
            "registry",
            "create",
            "e2",
            "--type",
            "anthropic-api-key",
            "--api-key",
            "k",
        ],
    )
    result = runner.invoke(app, ["provider", "registry", "edit", "e2"])
    assert result.exit_code != 0


def test_delete_requires_yes_on_non_tty(fleet_dir, stdin_not_tty) -> None:
    runner.invoke(
        app,
        [
            "provider",
            "registry",
            "create",
            "dx",
            "--type",
            "anthropic-api-key",
            "--api-key",
            "k",
        ],
    )
    result = runner.invoke(app, ["provider", "registry", "delete", "dx"])
    assert result.exit_code != 0
    assert "--yes" in result.output


def test_delete_with_yes_removes_record(fleet_dir, stdin_not_tty) -> None:
    runner.invoke(
        app,
        [
            "provider",
            "registry",
            "create",
            "dy",
            "--type",
            "anthropic-api-key",
            "--api-key",
            "k",
        ],
    )
    result = runner.invoke(app, ["provider", "registry", "delete", "dy", "--yes"])
    assert result.exit_code == 0
    # Now describing returns not-found.
    desc = runner.invoke(app, ["provider", "registry", "describe", "dy"])
    assert desc.exit_code != 0


# ---------------------------------------------------------------------------
# #831: `--context-window` CLI flag (litellm only)
#
# Pins the operator-supplied context_length used by render_hermes /
# render_openclaw. The flag is litellm-only — non-litellm types are
# rejected upfront so the operator doesn't silently set an unused value.
# ---------------------------------------------------------------------------


def test_create_litellm_with_context_window_persists_field(
    fleet_dir, stdin_not_tty
) -> None:
    """`provider registry create --type litellm --context-window 131072` writes the field."""
    with _mock_litellm_probe():
        result = runner.invoke(
            app,
            [
                "provider",
                "registry",
                "create",
                "clawrium-gtm-litellm",
                "--type",
                "vllm",
                "--litellm-url",
                "http://192.168.1.17:4000",
                "--model",
                "writer",
                "--api-key",
                "sk-master-1",
                "--context-window",
                "131072",
            ],
        )
    assert result.exit_code == 0, result.output
    record = get_provider("clawrium-gtm-litellm")
    assert record is not None
    assert record.get("context_window") == 131072


def test_create_litellm_without_context_window_omits_field(
    fleet_dir, stdin_not_tty
) -> None:
    """Default (no flag) does not set `context_window` on the record at all."""
    with _mock_litellm_probe():
        result = runner.invoke(
            app,
            [
                "provider",
                "registry",
                "create",
                "lt-no-ctx",
                "--type",
                "vllm",
                "--litellm-url",
                "http://10.0.0.5:4000",
                "--model",
                "writer",
                "--api-key",
                "sk-master-2",
            ],
        )
    assert result.exit_code == 0, result.output
    record = get_provider("lt-no-ctx")
    assert record is not None
    # The key is omitted entirely (renderer falls through to default).
    assert "context_window" not in record


def test_create_context_window_rejected_for_non_litellm(
    fleet_dir, stdin_not_tty
) -> None:
    """`--context-window` on a non-litellm `--type` exits non-zero."""
    result = runner.invoke(
        app,
        [
            "provider",
            "registry",
            "create",
            "anth",
            "--type",
            "anthropic-api-key",
            "--api-key",
            "sk-x",
            "--context-window",
            "200000",
        ],
    )
    assert result.exit_code != 0
    assert "--context-window only valid for vllm" in result.output


def test_create_context_window_rejects_non_positive(
    fleet_dir, stdin_not_tty
) -> None:
    """`--context-window 0` or negative exits non-zero."""
    result = runner.invoke(
        app,
        [
            "provider",
            "registry",
            "create",
            "lt-bad",
            "--type",
            "vllm",
            "--litellm-url",
            "http://10.0.0.5:4000",
            "--model",
            "writer",
            "--api-key",
            "sk-x",
            "--context-window",
            "0",
        ],
    )
    assert result.exit_code != 0
    assert "--context-window must be a positive integer" in result.output


def test_edit_litellm_adds_context_window(fleet_dir, stdin_not_tty) -> None:
    """`edit --context-window N` on an existing litellm record persists the value."""
    with _mock_litellm_probe():
        create_result = runner.invoke(
            app,
            [
                "provider",
                "registry",
                "create",
                "lt-edit",
                "--type",
                "vllm",
                "--litellm-url",
                "http://10.0.0.5:4000",
                "--model",
                "writer",
                "--api-key",
                "sk-y",
            ],
        )
    # S4 (ATX round 1): assert the setup `create` actually succeeded.
    # Otherwise the assertions below would mask a CLI regression.
    assert create_result.exit_code == 0, create_result.output
    # Sanity: field absent before edit.
    assert "context_window" not in (get_provider("lt-edit") or {})

    result = runner.invoke(
        app,
        [
            "provider",
            "registry",
            "edit",
            "lt-edit",
            "--context-window",
            "131072",
        ],
    )
    assert result.exit_code == 0, result.output
    assert get_provider("lt-edit").get("context_window") == 131072


def test_edit_context_window_rejected_for_non_litellm(
    fleet_dir, stdin_not_tty
) -> None:
    """`edit --context-window` on a non-litellm provider exits non-zero."""
    create_result = runner.invoke(
        app,
        [
            "provider",
            "registry",
            "create",
            "edit-anth",
            "--type",
            "anthropic-api-key",
            "--api-key",
            "k",
        ],
    )
    # S4 (ATX round 1): verify setup succeeded before exercising edit.
    assert create_result.exit_code == 0, create_result.output
    result = runner.invoke(
        app,
        [
            "provider",
            "registry",
            "edit",
            "edit-anth",
            "--context-window",
            "131072",
        ],
    )
    assert result.exit_code != 0
    assert "--context-window only valid for vllm" in result.output


def test_edit_context_window_rejects_non_positive(
    fleet_dir, stdin_not_tty
) -> None:
    """S5 (ATX round 1): `edit --context-window 0` (or negative) on an existing
    litellm record exits non-zero. Mirrors `test_create_context_window_rejects_non_positive`
    to exercise the guard at `provider.py:665`.
    """
    with _mock_litellm_probe():
        create_result = runner.invoke(
            app,
            [
                "provider",
                "registry",
                "create",
                "lt-edit-bad",
                "--type",
                "vllm",
                "--litellm-url",
                "http://10.0.0.5:4000",
                "--model",
                "writer",
                "--api-key",
                "sk-z",
            ],
        )
    assert create_result.exit_code == 0, create_result.output

    result = runner.invoke(
        app,
        [
            "provider",
            "registry",
            "edit",
            "lt-edit-bad",
            "--context-window",
            "0",
        ],
    )
    assert result.exit_code != 0
    assert "--context-window must be a positive integer" in result.output

    # Record must NOT have been mutated.
    assert "context_window" not in (get_provider("lt-edit-bad") or {})


# ---------------------------------------------------------------------------
# #1083: same-name re-registration over a legacy provider record
#
# A record whose type was removed/renamed by #1083 is replaced in place by
# `create` with the same name. Stored credentials and settings are reused,
# and providers.json is backed up once to providers.json.pre-1070.bak (0600).
# ---------------------------------------------------------------------------


def _seed_legacy(fleet_dir, record: dict) -> None:
    (fleet_dir / "providers.json").write_text(json.dumps([record], indent=2))


def _assert_backup_0600(fleet_dir) -> None:
    backup = fleet_dir / "providers.json.pre-1070.bak"
    assert backup.exists()
    assert backup.stat().st_mode & 0o777 == 0o600


def test_create_reregisters_legacy_openrouter_reusing_stored_key(
    fleet_dir, stdin_not_tty
) -> None:
    from clawrium.core.providers.storage import set_provider_api_key

    _seed_legacy(
        fleet_dir,
        {"name": "orx", "type": "openrouter", "default_model": "openai/gpt-4o"},
    )
    assert set_provider_api_key("orx", "sk-or-stored")

    result = runner.invoke(
        app,
        ["provider", "registry", "create", "orx", "--type", "openrouter-api-key"],
    )

    assert result.exit_code == 0, result.output
    assert "re-registered" in result.output
    record = get_provider("orx")
    assert record["type"] == "openrouter-api-key"
    assert record["default_model"] == "openai/gpt-4o"
    assert get_provider_api_key("orx") == "sk-or-stored"
    _assert_backup_0600(fleet_dir)
    backup = json.loads((fleet_dir / "providers.json.pre-1070.bak").read_text())
    assert backup[0]["type"] == "openrouter"


def test_create_reregisters_legacy_litellm_as_vllm_reusing_settings(
    fleet_dir, stdin_not_tty
) -> None:
    from clawrium.core.providers.storage import set_provider_api_key

    _seed_legacy(
        fleet_dir,
        {
            "name": "lt-old",
            "type": "litellm",
            "endpoint": "http://10.0.0.5:4000",
            "default_model": "writer",
        },
    )
    assert set_provider_api_key("lt-old", "sk-litellm-stored")

    with _mock_litellm_probe() as probe:
        result = runner.invoke(
            app, ["provider", "registry", "create", "lt-old", "--type", "vllm"]
        )

    assert result.exit_code == 0, result.output
    assert "re-registered" in result.output
    probe.assert_called_once_with("http://10.0.0.5:4000", "sk-litellm-stored")
    record = get_provider("lt-old")
    assert record["type"] == "vllm"
    assert record["endpoint"] == "http://10.0.0.5:4000"
    assert record["default_model"] == "writer"
    assert get_provider_api_key("lt-old") == "sk-litellm-stored"
    _assert_backup_0600(fleet_dir)


def test_create_over_current_type_record_is_still_duplicate(
    fleet_dir, stdin_not_tty
) -> None:
    from clawrium.core.providers.storage import set_provider_api_key

    _seed_legacy(fleet_dir, {"name": "or-new", "type": "openrouter-api-key"})
    assert set_provider_api_key("or-new", "sk-or-current")

    result = runner.invoke(
        app,
        ["provider", "registry", "create", "or-new", "--type", "openrouter-api-key"],
    )

    assert result.exit_code != 0
    assert "already exists" in result.output
    assert get_provider_api_key("or-new") == "sk-or-current"
    assert not (fleet_dir / "providers.json.pre-1070.bak").exists()


def test_create_reregisters_legacy_bedrock_static_keys_reusing_them(
    fleet_dir, stdin_not_tty
) -> None:
    from clawrium.core.providers.storage import set_provider_aws_credentials

    _seed_legacy(
        fleet_dir,
        {
            "name": "bed-old",
            "type": "bedrock",
            "region": "us-west-2",
            "default_model": "anthropic.claude-3-haiku-20240307-v1:0",
        },
    )
    assert set_provider_aws_credentials("bed-old", "AKIA-STORED", "SECRET-STORED")

    result = runner.invoke(
        app,
        ["provider", "registry", "create", "bed-old", "--type", "bedrock-access-keys"],
    )

    assert result.exit_code == 0, result.output
    assert "re-registered" in result.output
    record = get_provider("bed-old")
    assert record["type"] == "bedrock-access-keys"
    assert record["region"] == "us-west-2"
    assert record["default_model"] == "anthropic.claude-3-haiku-20240307-v1:0"
    assert get_provider_aws_credentials("bed-old") == ("AKIA-STORED", "SECRET-STORED")
    _assert_backup_0600(fleet_dir)


def test_edit_legacy_record_points_at_reregistration(fleet_dir, stdin_not_tty) -> None:
    from clawrium.core.providers.storage import set_provider_api_key

    _seed_legacy(fleet_dir, {"name": "or-legacy", "type": "openrouter"})
    assert set_provider_api_key("or-legacy", "sk-or-stored")

    result = runner.invoke(
        app, ["provider", "registry", "edit", "or-legacy", "--model", "x/y"]
    )

    assert result.exit_code != 0
    assert "renamed to 'openrouter-api-key'" in result.output
    assert "Re-register it under the same name" in result.output
    record = get_provider("or-legacy")
    assert record["type"] == "openrouter"
    assert "default_model" not in record


@pytest.mark.parametrize(
    "removed_type",
    ["opencode", "opencode-go", "vertex", "zai", "litellm", "anthropic", "bedrock"],
)
def test_create_rejects_removed_or_renamed_types(
    fleet_dir, stdin_not_tty, removed_type
) -> None:
    result = runner.invoke(
        app,
        [
            "provider", "registry", "create", "gone", "--type", removed_type,
            "--api-key", "sk-test",
        ],
    )
    assert result.exit_code != 0
    assert get_provider("gone") is None
    assert get_provider_api_key("gone") is None
