"""`clawctl provider` — Pattern A attachable (Bundle 4 / #509).

`provider registry` is the ONLY CRUD entrypoint for inference-backend
providers per plan §3 / §4. Per-agent `attach/detach/get` lives under
`clawctl agent provider`.

The CLI layer delegates every storage operation to
`clawrium.core.providers.storage` (untouched per plan §2 guardrail).

Non-interactive contract (plan §7):

- `--type` is always required.
- For Ollama: `--ollama-url` is required.
- For AWS Bedrock: either static `--access-key` + `--secret-key`, or the
  complete non-secret AWS Identity Center `--sso-*` profile metadata is required.
- For every other (cloud) provider: `--api-key` OR `--api-key-stdin`
  is required.
- If a mandatory flag is missing AND stdin is not a TTY: fail fast.
- If a mandatory flag is missing AND stdin IS a TTY: the verb may
  prompt (`--api-key`/`--access-key`/etc. fall back to `typer.prompt`
  with `hide_input=True`).
"""

from __future__ import annotations

import sys
from datetime import datetime, timezone
from typing import Optional

import typer

from clawrium.cli.clawctl._common import (
    OutputFormat,
    confirm_destructive,
    now_seconds_since,
    require_flag,
    stdin_is_tty,
)
from clawrium.cli.output import (
    dump_json,
    dump_name,
    dump_yaml,
    emit_error,
    render_table,
    stream_action,
)
from clawrium.core.pi import (
    PI_CODEX_MODELS,
    PiProvisioningError,
    validate_bedrock_sso_provider,
)
from clawrium.core.providers.storage import (
    DuplicateProviderError,
    InvalidLiteLLMUrlError,
    InvalidOllamaUrlError,
    InvalidProviderNameError,
    InvalidProviderTypeError,
    LiteLLMConnectionError,
    OllamaConnectionError,
    ProvidersFileCorruptedError,
    CLAUDE_OAUTH_PROVIDER_TYPE,
    CODEX_OAUTH_PROVIDER_TYPE,
    PROVIDER_MODELS,
    ProviderValidationError,
    create_provider,
    fetch_litellm_models,
    fetch_ollama_models,
    get_provider,
    get_provider_api_key,
    get_provider_aws_credentials,
    is_legacy_provider_type,
    legacy_provider_message,
    provider_family,
    load_providers,
    remove_provider,
    remove_provider_api_key,
    remove_provider_aws_credentials,
    set_provider_api_key,
    set_provider_aws_credentials,
    update_provider,
    validate_litellm_url,
    validate_ollama_url,
    validate_provider_name,
    validate_provider_type,
)

__all__ = ["provider_app"]


provider_app = typer.Typer(
    name="provider",
    help="Inference backend providers (Pattern A attachable).",
    no_args_is_help=True,
    rich_markup_mode=None,
    add_completion=False,
)

provider_registry_app = typer.Typer(
    name="registry",
    help="CRUD entrypoint for the provider registry.",
    no_args_is_help=True,
    rich_markup_mode=None,
    add_completion=False,
)


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def _now_iso() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def _safe_load_providers() -> list[dict]:
    try:
        return load_providers()
    except ProvidersFileCorruptedError as exc:
        emit_error(str(exc), hint="check ~/.config/clawrium/providers.json")


def _safe_get_provider(name: str) -> dict:
    try:
        record = get_provider(name)
    except ProvidersFileCorruptedError as exc:
        emit_error(str(exc), hint="check ~/.config/clawrium/providers.json")
    if not record:
        emit_error(
            f"provider {name!r} not found",
            hint="clawctl provider registry get",
        )
    return record  # type: ignore[return-value]


def _provider_to_row(record: dict) -> dict:
    """Render a provider record as a serializable row (plan §6.5 shape).

    Credentials are summarized — never exported in plaintext. The
    `credentials_status` field is `set`/`unset`/`partial` so `get -o
    json` consumers can see whether the provider is usable without
    leaking the secret values.
    """
    name = record.get("name", "")
    ptype = record.get("type", "")
    creds_status = (
        "sso"
        if ptype == "bedrock-sso"
        or (ptype == "bedrock" and record.get("credential_source") == "aws-sso")
        else _credentials_status(name, ptype)
    )
    return {
        "kind": "provider",
        "name": name,
        "type": ptype,
        "model": record.get("default_model") or "",
        "endpoint": record.get("endpoint") or "",
        "credentials": creds_status,
        "age_seconds": now_seconds_since(record.get("created_at")),
        "created_at": record.get("created_at"),
        "updated_at": record.get("updated_at"),
    }


def _credentials_status(name: str, ptype: str) -> str:
    if ptype in ("ollama", CLAUDE_OAUTH_PROVIDER_TYPE, CODEX_OAUTH_PROVIDER_TYPE):
        return "n/a"
    if ptype in ("bedrock-access-keys", "bedrock"):
        access, secret = get_provider_aws_credentials(name)
        if access and secret:
            return "set"
        if access or secret:
            return "partial"
        return "unset"
    api_key = get_provider_api_key(name)
    return "set" if api_key else "unset"


def _read_secret_from_stdin(flag: str) -> str:
    data = sys.stdin.read()
    value = data.strip("\n").rstrip("\r")
    if not value:
        emit_error(
            f"empty value on stdin for {flag}",
            hint=f"pipe a non-empty value into {flag}",
        )
    return value


def _resolve_api_key(
    api_key: Optional[str],
    api_key_stdin: bool,
    *,
    required: bool = True,
) -> Optional[str]:
    if api_key_stdin and api_key:
        emit_error(
            "cannot combine --api-key with --api-key-stdin",
            hint="pass exactly one",
        )
    if api_key_stdin:
        return _read_secret_from_stdin("--api-key-stdin")
    if api_key:
        return api_key
    if not required:
        return None
    if not stdin_is_tty():
        emit_error(
            "missing required flag --api-key",
            hint="pass --api-key or --api-key-stdin",
        )
    return typer.prompt("API key", hide_input=True)


# ---------------------------------------------------------------------------
# create
# ---------------------------------------------------------------------------


@provider_registry_app.command("create")
def create(
    name: str = typer.Argument(..., help="Unique provider name."),
    provider_type: str = typer.Option(
        ...,
        "--type",
        "-t",
        help=(
            "Provider type (anthropic-api-key, openai-api-key, openrouter-api-key, "
            "ollama, vllm, claude-code-oauth, claude-code-api-key, codex-oauth, "
            "bedrock-sso, bedrock-access-keys)."
        ),
    ),
    model: Optional[str] = typer.Option(
        None, "--model", "-m", help="Default model id."
    ),
    api_key: Optional[str] = typer.Option(
        None, "--api-key", help="API key for cloud providers."
    ),
    api_key_stdin: bool = typer.Option(
        False, "--api-key-stdin", help="Read API key from stdin."
    ),
    access_key: Optional[str] = typer.Option(
        None, "--access-key", help="AWS access key id (Bedrock)."
    ),
    secret_key: Optional[str] = typer.Option(
        None, "--secret-key", help="AWS secret access key (Bedrock)."
    ),
    region: Optional[str] = typer.Option(
        None, "--region", help="AWS region (Bedrock)."
    ),
    sso_profile: Optional[str] = typer.Option(
        None,
        "--sso-profile",
        help="Dedicated AWS Identity Center profile name (Bedrock).",
    ),
    sso_start_url: Optional[str] = typer.Option(
        None, "--sso-start-url", help="AWS Identity Center start URL (Bedrock)."
    ),
    sso_region: Optional[str] = typer.Option(
        None, "--sso-region", help="AWS Identity Center region (Bedrock)."
    ),
    sso_account_id: Optional[str] = typer.Option(
        None,
        "--sso-account-id",
        help="AWS account ID assigned to the profile (Bedrock).",
    ),
    sso_role_name: Optional[str] = typer.Option(
        None, "--sso-role-name", help="AWS IAM Identity Center role name (Bedrock)."
    ),
    ollama_url: Optional[str] = typer.Option(
        None, "--ollama-url", help="Ollama server URL (Ollama)."
    ),
    litellm_url: Optional[str] = typer.Option(
        None,
        "--litellm-url",
        help="OpenAI-compatible server URL (vllm; vLLM or a LiteLLM proxy).",
    ),
    context_window: Optional[int] = typer.Option(
        None,
        "--context-window",
        help=(
            "Model context window in tokens (vllm only). Honoured by "
            "hermes and openclaw renderers; both fall back to ~65k (65536) "
            "when unset."
        ),
    ),
) -> None:
    """Register a provider non-interactively when flags are supplied."""
    try:
        validate_provider_name(name)
    except InvalidProviderNameError as exc:
        emit_error(str(exc))
    try:
        validate_provider_type(provider_type)
    except InvalidProviderTypeError as exc:
        emit_error(str(exc))

    # #831: --context-window is vllm-only (same pattern as
    # --litellm-url / --ollama-url). Reject upfront so the operator
    # doesn't silently get an ignored value persisted on, e.g., a
    # bedrock record.
    if context_window is not None and provider_type != "vllm":
        emit_error(
            "--context-window only valid for vllm providers",
            hint="omit --context-window for this provider type",
        )
    if context_window is not None and context_window <= 0:
        emit_error(
            "--context-window must be a positive integer",
            hint="pin to the model's actual context window (e.g. 131072)",
        )
    if ollama_url is not None and provider_type != "ollama":
        emit_error("--ollama-url only valid for ollama providers")
    if litellm_url is not None and provider_type != "vllm":
        emit_error("--litellm-url only valid for vllm providers")
    sso_values = (sso_profile, sso_start_url, sso_region, sso_account_id, sso_role_name)
    if any(sso_values) and provider_type != "bedrock-sso":
        emit_error("--sso-* flags are only valid for bedrock-sso providers")

    # A same-name record whose type was removed by #1083 is replaced in place
    # and keeps its stored credentials; any other existing record is a
    # duplicate.
    try:
        existing = get_provider(name)
    except ProvidersFileCorruptedError as exc:
        emit_error(str(exc), hint="check ~/.config/clawrium/providers.json")
    if existing is not None and not is_legacy_provider_type(existing.get("type")):
        emit_error(
            f"provider {name!r} already exists",
            hint="clawctl provider registry describe " + name,
        )
    replacing = existing is not None
    now = _now_iso()

    def _create(record: dict, **credentials) -> None:
        try:
            create_provider(record, **credentials)
        except DuplicateProviderError as exc:
            emit_error(str(exc))
        except ProviderValidationError as exc:
            emit_error(str(exc), hint="pass the credential flags for this type")
        verb = "re-registered" if replacing else "created"
        stream_action(
            resource=f"provider/{name}", message=f"{verb} (type={provider_type})"
        )

    if provider_type in (CLAUDE_OAUTH_PROVIDER_TYPE, CODEX_OAUTH_PROVIDER_TYPE):
        if any(
            (
                api_key is not None,
                api_key_stdin,
                access_key is not None,
                secret_key is not None,
                region is not None,
                ollama_url is not None,
                litellm_url is not None,
                context_window is not None,
            )
        ):
            emit_error(
                f"{provider_type} providers do not accept provider-scoped credentials or settings",
                hint="attach the provider to its matching agent type to import its OAuth credential into that agent's private secret scope",
            )
        record = {"name": name, "type": provider_type, "created_at": now, "updated_at": now}
        if provider_type == CODEX_OAUTH_PROVIDER_TYPE:
            # Pi pins its Codex model on the provider record; the native
            # Codex agent ignores it (#1083 D1).
            if model is None and existing is not None:
                model = existing.get("default_model")
            if model is not None:
                if model not in PI_CODEX_MODELS:
                    emit_error(
                        f"codex-oauth model {model!r} is not supported by pinned Pi 0.73.1",
                        hint="supported: " + ", ".join(sorted(PI_CODEX_MODELS)),
                    )
                record["default_model"] = model
        elif model is not None:
            emit_error(f"{provider_type} providers do not accept --model")
        _create(record)
        return

    if provider_type == "ollama":
        if ollama_url is None and existing is not None:
            ollama_url = existing.get("endpoint")
        require_flag(ollama_url, flag="--ollama-url")
        if not ollama_url and stdin_is_tty():
            ollama_url = typer.prompt(
                "Ollama server URL", default="http://localhost:11434"
            )
        try:
            ollama_url = validate_ollama_url(ollama_url or "")
        except InvalidOllamaUrlError as exc:
            emit_error(str(exc))
        try:
            available = [m["id"] for m in fetch_ollama_models(ollama_url)]
        except OllamaConnectionError as exc:
            emit_error(getattr(exc, "user_message", str(exc)))
        _create(
            {
                "name": name,
                "type": provider_type,
                "endpoint": ollama_url,
                "default_model": model or (available[0] if available else None),
                "available_models": available,
                "created_at": now,
                "updated_at": now,
            }
        )
        return

    if provider_type == "vllm":
        if litellm_url is None and existing is not None:
            litellm_url = existing.get("endpoint")
        if model is None and existing is not None:
            model = existing.get("default_model")
        require_flag(litellm_url, flag="--litellm-url")
        if not model:
            emit_error(
                "missing required flag --model",
                hint="vllm providers require an explicit model id",
            )
        try:
            litellm_url = validate_litellm_url(litellm_url or "")
        except InvalidLiteLLMUrlError as exc:
            emit_error(str(exc))
        resolved_key = _resolve_api_key(
            api_key, api_key_stdin, required=not _has_stored_key(replacing, name)
        )
        probe_key = resolved_key or get_provider_api_key(name)
        # Probe /v1/models. Failure is non-fatal: the server may be off
        # at create-time; operators can rerun `provider registry
        # refresh` once it's up.
        try:
            available = fetch_litellm_models(litellm_url, probe_key or "")
        except LiteLLMConnectionError as exc:
            typer.echo(
                f"warning: could not list models from server: {exc}",
                err=True,
            )
            available = []
        record = {
            "name": name,
            "type": provider_type,
            "endpoint": litellm_url,
            "default_model": model,
            "available_models": available,
            "created_at": now,
            "updated_at": now,
        }
        # #831: persist operator-supplied context_window so render_hermes
        # / render_openclaw emit it on the next configure / sync.
        if context_window is not None:
            record["context_window"] = context_window
        _create(record, api_key=resolved_key)
        return

    if provider_type == "bedrock-sso":
        if access_key or secret_key:
            emit_error("cannot combine static AWS keys with AWS Identity Center SSO")
        if api_key is not None or api_key_stdin:
            emit_error("cannot combine API keys with AWS Identity Center SSO")
        record = {
            "name": name,
            "type": provider_type,
            "default_model": model,
            "aws_profile": sso_profile,
            "region": region,
            "sso_start_url": sso_start_url,
            "sso_region": sso_region,
            "sso_account_id": sso_account_id,
            "sso_role_name": sso_role_name,
            "created_at": now,
            "updated_at": now,
        }
        if existing is not None:
            for key, value in existing.items():
                if record.get(key) is None and key in record:
                    record[key] = value
        try:
            validate_bedrock_sso_provider(record)
        except PiProvisioningError as exc:
            emit_error(
                str(exc),
                hint="provide --model, --region, and every --sso-* setting",
            )
        _create(record)
        return

    if provider_type == "bedrock-access-keys":
        if api_key is not None or api_key_stdin:
            emit_error(
                "--api-key/--api-key-stdin are not valid for bedrock providers"
            )
        stored_keys = replacing and all(get_provider_aws_credentials(name))
        aws_credentials = None
        if access_key or secret_key or not stored_keys:
            require_flag(access_key, flag="--access-key")
            require_flag(secret_key, flag="--secret-key")
            if not access_key and stdin_is_tty():
                access_key = typer.prompt("AWS Access Key ID", hide_input=True)
            if not secret_key and stdin_is_tty():
                secret_key = typer.prompt("AWS Secret Access Key", hide_input=True)
            if not access_key or not secret_key:
                emit_error("AWS access key and secret key are required for Bedrock")
            aws_credentials = (access_key, secret_key)
        record = {
            "name": name,
            "type": provider_type,
            "default_model": model,
            "created_at": now,
            "updated_at": now,
        }
        if region:
            record["region"] = region
        _create(record, aws_credentials=aws_credentials)
        return

    # Cloud provider with API key.
    resolved_key = _resolve_api_key(
        api_key, api_key_stdin, required=not _has_stored_key(replacing, name)
    )
    if not resolved_key and not _has_stored_key(replacing, name):
        emit_error("API key is required")
    _create(
        {
            "name": name,
            "type": provider_type,
            "default_model": model,
            "created_at": now,
            "updated_at": now,
        },
        api_key=resolved_key,
    )


def _has_stored_key(replacing: bool, name: str) -> bool:
    """Whether a re-registration can reuse the provider's stored API key."""
    return replacing and bool(get_provider_api_key(name))


# ---------------------------------------------------------------------------
# get
# ---------------------------------------------------------------------------


@provider_registry_app.command("get")
def get(
    output: OutputFormat = typer.Option(
        OutputFormat.table, "--output", "-o", help="Output format."
    ),
    types: bool = typer.Option(
        False,
        "--types",
        help="List supported provider types (catalog) instead of records.",
    ),
    no_headers: bool = typer.Option(
        False, "--no-headers", help="Skip the header row (table modes)."
    ),
) -> None:
    """List providers (default) or supported provider types (`--types`)."""
    if types:
        _emit_types(output, no_headers=no_headers)
        return

    rows = [_provider_to_row(p) for p in _safe_load_providers()]

    if output is OutputFormat.json:
        typer.echo(dump_json(rows), nl=False)
        return
    if output is OutputFormat.yaml:
        typer.echo(dump_yaml(rows), nl=False)
        return
    if output is OutputFormat.name:
        typer.echo(dump_name(rows), nl=False)
        return

    if output is OutputFormat.wide:
        headers = ["NAME", "TYPE", "MODEL", "ENDPOINT", "CREDENTIALS"]
        body = [
            [
                str(r["name"]),
                str(r["type"]),
                str(r["model"] or "-"),
                str(r["endpoint"] or "-"),
                str(r["credentials"]),
            ]
            for r in rows
        ]
    else:
        headers = ["NAME", "TYPE", "MODEL", "CREDENTIALS"]
        body = [
            [
                str(r["name"]),
                str(r["type"]),
                str(r["model"] or "-"),
                str(r["credentials"]),
            ]
            for r in rows
        ]
    typer.echo(render_table(headers, body, no_headers=no_headers), nl=False)


def _emit_types(output: OutputFormat, *, no_headers: bool) -> None:
    from clawrium.core.providers.models import get_model_count

    rows = [
        {
            "kind": "provider-type",
            "name": ptype,
            "endpoint": (cfg.get("endpoint") or ""),
            "model_count": (0 if ptype == "ollama" else get_model_count(ptype)),
        }
        for ptype, cfg in sorted(PROVIDER_MODELS.items())
    ]
    if output is OutputFormat.json:
        typer.echo(dump_json(rows), nl=False)
        return
    if output is OutputFormat.yaml:
        typer.echo(dump_yaml(rows), nl=False)
        return
    if output is OutputFormat.name:
        typer.echo(dump_name(rows), nl=False)
        return
    headers = ["NAME", "ENDPOINT", "MODELS"]
    body = [
        [str(r["name"]), str(r["endpoint"] or "-"), str(r["model_count"] or "-")]
        for r in rows
    ]
    typer.echo(render_table(headers, body, no_headers=no_headers), nl=False)


# ---------------------------------------------------------------------------
# describe
# ---------------------------------------------------------------------------


@provider_registry_app.command("describe")
def describe(
    name: str = typer.Argument(..., help="Provider name."),
    output: OutputFormat = typer.Option(
        OutputFormat.table, "--output", "-o", help="Output format (table|json|yaml)."
    ),
) -> None:
    """Show full details of a provider."""
    record = _safe_get_provider(name)
    row = _provider_to_row(record)

    if output is OutputFormat.json:
        typer.echo(dump_json([row]), nl=False)
        return
    if output is OutputFormat.yaml:
        typer.echo(dump_yaml([row]), nl=False)
        return

    typer.echo(f"Name:         {row['name']}")
    typer.echo("Kind:         provider")
    typer.echo(f"Type:         {row['type']}")
    typer.echo(f"Model:        {row['model'] or '-'}")
    if row["endpoint"]:
        typer.echo(f"Endpoint:     {row['endpoint']}")
    typer.echo(f"Credentials:  {row['credentials']}")
    if row.get("created_at"):
        typer.echo(f"Created:      {row['created_at']}")
    if row.get("updated_at"):
        typer.echo(f"Updated:      {row['updated_at']}")
    available = record.get("available_models") or []
    if available:
        typer.echo(f"Models ({len(available)}):")
        for m in available:
            typer.echo(f"  - {m}")


# ---------------------------------------------------------------------------
# delete
# ---------------------------------------------------------------------------


@provider_registry_app.command("delete")
def delete(
    name: str = typer.Argument(..., help="Provider name."),
    yes: bool = typer.Option(False, "--yes", "-y", help="Skip confirmation."),
) -> None:
    """Delete a provider record and its stored credentials."""
    record = _safe_get_provider(name)
    confirm_destructive(prompt=f"Delete provider {name!r}?", yes=yes)
    ptype = record.get("type")
    if not remove_provider(name):
        emit_error(f"failed to delete provider {name!r}")
    if provider_family(ptype or "") == "bedrock":
        remove_provider_aws_credentials(name)
    elif ptype not in ("ollama", CLAUDE_OAUTH_PROVIDER_TYPE, CODEX_OAUTH_PROVIDER_TYPE):
        remove_provider_api_key(name)
    typer.echo(f"provider/{name}: deleted")


# ---------------------------------------------------------------------------
# edit
# ---------------------------------------------------------------------------


@provider_registry_app.command("edit")
def edit(
    name: str = typer.Argument(..., help="Provider name."),
    model: Optional[str] = typer.Option(
        None, "--model", "-m", help="New default model id."
    ),
    api_key: Optional[str] = typer.Option(
        None, "--api-key", help="New API key (cloud provider)."
    ),
    api_key_stdin: bool = typer.Option(
        False, "--api-key-stdin", help="Read new API key from stdin."
    ),
    access_key: Optional[str] = typer.Option(
        None, "--access-key", help="New AWS access key id (Bedrock)."
    ),
    secret_key: Optional[str] = typer.Option(
        None, "--secret-key", help="New AWS secret access key (Bedrock)."
    ),
    region: Optional[str] = typer.Option(
        None, "--region", help="New AWS region (Bedrock)."
    ),
    ollama_url: Optional[str] = typer.Option(
        None, "--ollama-url", help="New Ollama server URL (Ollama)."
    ),
    litellm_url: Optional[str] = typer.Option(
        None,
        "--litellm-url",
        help="New OpenAI-compatible server URL (vllm).",
    ),
    context_window: Optional[int] = typer.Option(
        None,
        "--context-window",
        help=(
            "Model context window in tokens (vllm only). Honoured by "
            "hermes and openclaw renderers; re-render with `clawctl agent "
            "sync` to push the new value to the agent host."
        ),
    ),
) -> None:
    """Edit an existing provider record."""
    record = _safe_get_provider(name)
    ptype = record.get("type")
    if is_legacy_provider_type(ptype):
        emit_error(legacy_provider_message(record))

    if ptype in (CLAUDE_OAUTH_PROVIDER_TYPE, CODEX_OAUTH_PROVIDER_TYPE):
        emit_error(
            f"{ptype} providers have no provider-scoped editable settings",
            hint="attach the provider to its matching agent type to refresh its local OAuth credential",
        )

    if not any(
        [
            model,
            api_key,
            api_key_stdin,
            access_key,
            secret_key,
            region,
            ollama_url,
            litellm_url,
            context_window is not None,
        ]
    ):
        emit_error(
            "no changes specified",
            hint=(
                "pass --model / --api-key / --access-key / --secret-key / "
                "--region / --ollama-url / --litellm-url / --context-window"
            ),
        )

    # #831: --context-window is vllm-only. Reject upfront on the
    # existing record's type (mirrors --litellm-url gating below).
    if context_window is not None:
        if ptype != "vllm":
            emit_error(
                "--context-window only valid for vllm providers",
                hint=f"provider {name!r} is type {ptype!r}",
            )
        if context_window <= 0:
            emit_error(
                "--context-window must be a positive integer",
                hint="pin to the model's actual context window (e.g. 131072)",
            )

    available: Optional[list[str]] = None
    if ollama_url is not None:
        if ptype != "ollama":
            emit_error("--ollama-url only valid for ollama providers")
        try:
            ollama_url = validate_ollama_url(ollama_url)
        except InvalidOllamaUrlError as exc:
            emit_error(str(exc))
        try:
            available = [m["id"] for m in fetch_ollama_models(ollama_url)]
        except OllamaConnectionError as exc:
            emit_error(getattr(exc, "user_message", str(exc)))

    if litellm_url is not None:
        if ptype != "vllm":
            emit_error("--litellm-url only valid for vllm providers")
        try:
            litellm_url = validate_litellm_url(litellm_url)
        except InvalidLiteLLMUrlError as exc:
            emit_error(str(exc))
        # Re-probe /v1/models using the new key (if supplied) or the
        # currently-stored one. Probe failure surfaces as a warning so
        # an `edit` doesn't fail just because the proxy is offline.
        probe_key = (
            api_key
            if api_key
            else (None if api_key_stdin else get_provider_api_key(name))
        )
        if probe_key:
            try:
                available = fetch_litellm_models(litellm_url, probe_key)
            except LiteLLMConnectionError as exc:
                typer.echo(
                    f"warning: could not list models from proxy: {exc}",
                    err=True,
                )
                available = None

    new_api_key: Optional[str] = None
    if api_key or api_key_stdin:
        if ptype == "bedrock-sso":
            emit_error("cannot combine API keys with AWS Identity Center SSO")
        if ptype in ("ollama", "bedrock-access-keys"):
            emit_error(f"--api-key is not valid for {ptype} providers")
        new_api_key = _resolve_api_key(api_key, api_key_stdin, required=True)

    if access_key or secret_key:
        if ptype == "bedrock-sso":
            emit_error("cannot combine static AWS keys with AWS Identity Center SSO")
        if ptype != "bedrock-access-keys":
            emit_error(
                "--access-key/--secret-key only valid for bedrock-access-keys providers"
            )
        if not (access_key and secret_key):
            emit_error(
                "both --access-key and --secret-key are required when updating AWS creds"
            )

    if region and ptype not in ("bedrock-access-keys", "bedrock-sso"):
        emit_error("--region only valid for bedrock providers")

    def apply(p: dict) -> dict:
        if model is not None:
            p["default_model"] = model
        if ollama_url is not None:
            p["endpoint"] = ollama_url
            if available is not None:
                p["available_models"] = available
        if litellm_url is not None:
            p["endpoint"] = litellm_url
            if available is not None:
                p["available_models"] = available
        if region:
            p["region"] = region
        # #831: persist vllm context_window override. The next
        # `clawctl agent sync` for any hermes/openclaw agent attached
        # to this provider will re-render with the new value.
        if context_window is not None:
            p["context_window"] = context_window
        p["updated_at"] = _now_iso()
        return p

    if not update_provider(name, apply):
        emit_error(f"failed to update provider {name!r}")

    if new_api_key is not None:
        set_provider_api_key(name, new_api_key)
    if access_key and secret_key:
        set_provider_aws_credentials(name, access_key, secret_key)

    typer.echo(f"provider/{name}: updated")


# ---------------------------------------------------------------------------
# refresh
# ---------------------------------------------------------------------------


@provider_registry_app.command("refresh")
def refresh(
    name: str = typer.Argument(
        ..., help="Endpoint-backed provider name (ollama or vllm) to refresh."
    ),
) -> None:
    """Refresh available models from an endpoint-backed provider.

    Works for Ollama (hits /api/tags) and vllm (hits /v1/models with the
    stored bearer key).
    """
    record = _safe_get_provider(name)
    ptype = record.get("type")
    if ptype not in ("ollama", "vllm"):
        emit_error(
            f"refresh only applies to ollama/vllm providers (got {ptype!r})",
            hint="this is a no-op for cloud providers",
        )
    endpoint = record.get("endpoint")
    if not endpoint:
        emit_error(f"provider {name!r} has no endpoint configured")

    if ptype == "ollama":
        try:
            available = [m["id"] for m in fetch_ollama_models(endpoint)]
        except OllamaConnectionError as exc:
            emit_error(getattr(exc, "user_message", str(exc)))
    else:  # vllm
        stored_key = get_provider_api_key(name)
        if not stored_key:
            emit_error(
                f"provider {name!r} has no stored API key",
                hint=f"clawctl provider registry edit {name} --api-key …",
            )
        try:
            available = fetch_litellm_models(endpoint, stored_key)
        except LiteLLMConnectionError as exc:
            emit_error(str(exc))

    def apply(p: dict) -> dict:
        p["available_models"] = available
        p["updated_at"] = _now_iso()
        return p

    if not update_provider(name, apply):
        emit_error(f"failed to refresh provider {name!r}")
    typer.echo(f"provider/{name}: refreshed ({len(available)} models)")


# Register sub-group.
provider_app.add_typer(provider_registry_app, name="registry")
