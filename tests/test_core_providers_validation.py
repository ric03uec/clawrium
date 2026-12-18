"""Mocked live-provider discovery tests."""

import json
import stat
import subprocess
import sys
from unittest.mock import Mock

import pytest
import requests

from clawrium.core.providers import storage
from clawrium.core.providers.models import select_default_model


@pytest.fixture(autouse=True)
def no_dns(monkeypatch):
    monkeypatch.setattr(storage.socket, "getaddrinfo", lambda *args: [])


def response(body):
    result = Mock()
    result.json.return_value = body
    return result


FETCHERS = [
    (storage.fetch_openai_models, ("dummy-test-key",), "data"),
    (storage.fetch_anthropic_models, ("dummy-test-key",), "data"),
    (storage.fetch_openrouter_models, ("dummy-test-key",), "data"),
    (storage.fetch_vllm_models, ("http://localhost:8000", "dummy-test-key"), "data"),
    (storage.fetch_ollama_models, ("http://localhost:11434",), "models"),
]


@pytest.mark.parametrize("fetch,args,key", FETCHERS)
def test_success(fetch, args, key, monkeypatch):
    item = {"name": "embed-test"} if key == "models" else {"id": "embed-test"}
    get = Mock(return_value=response({key: [item]}))
    monkeypatch.setattr(storage.requests, "get", get)
    result = fetch(*args)
    assert result[0]["id"] == "embed-test"
    if fetch in (storage.fetch_vllm_models, storage.fetch_ollama_models):
        assert result[0]["text_capable"] is False
    assert get.call_args.kwargs["allow_redirects"] is False
    assert get.call_args.kwargs["timeout"] > 0


@pytest.mark.parametrize("fetch,args,key", FETCHERS)
def test_http_error_body_and_redaction(fetch, args, key, monkeypatch):
    upstream = requests.Response()
    upstream.status_code = 401
    upstream._content = b"Access denied dummy-test-key"
    mock = response({})
    mock.raise_for_status.side_effect = requests.HTTPError(response=upstream)
    monkeypatch.setattr(storage.requests, "get", Mock(return_value=mock))
    with pytest.raises(storage.ProviderValidationError) as exc:
        fetch(*args)
    assert "Access denied" in str(exc.value)
    if fetch != storage.fetch_ollama_models:
        assert "dummy-test-key" not in str(exc.value)


@pytest.mark.parametrize("fetch,args,key", FETCHERS)
def test_timeout(fetch, args, key, monkeypatch):
    monkeypatch.setattr(storage.requests, "get", Mock(side_effect=requests.Timeout()))
    with pytest.raises(storage.ProviderValidationError):
        fetch(*args)


@pytest.mark.parametrize("fetch,args,key", FETCHERS)
def test_malformed(fetch, args, key, monkeypatch):
    monkeypatch.setattr(
        storage.requests, "get", Mock(return_value=response({key: "bad"}))
    )
    with pytest.raises(storage.ProviderValidationError):
        fetch(*args)


@pytest.mark.parametrize("fetch,args,key", FETCHERS[:4])
@pytest.mark.parametrize("kind", ["http", "malformed", "invalid-json"])
def test_escaped_credential_and_upstream_text(fetch, args, key, kind, monkeypatch):
    upstream = response({key: "invalid"})
    upstream.text = r"upstream detail: d\u0075mmy-test-key"
    if kind == "http":
        http_response = requests.Response()
        http_response.status_code = 401
        http_response._content = upstream.text.encode()
        upstream.raise_for_status.side_effect = requests.HTTPError(
            response=http_response
        )
    elif kind == "invalid-json":
        upstream.json.side_effect = ValueError("invalid")
    monkeypatch.setattr(storage.requests, "get", Mock(return_value=upstream))
    with pytest.raises(storage.ProviderValidationError) as exc:
        fetch(*args)
    assert "upstream detail" in str(exc.value)
    assert "dummy-test-key" not in str(exc.value)
    assert r"d\u0075mmy-test-key" not in str(exc.value)


def test_ollama_ignores_unnamed_models_and_preserves_cli_error(monkeypatch):
    upstream = response({"models": [{"name": "good"}, {}, None]})
    monkeypatch.setattr(storage.requests, "get", Mock(return_value=upstream))
    assert [
        model["id"] for model in storage.fetch_ollama_models("http://localhost")
    ] == ["good"]
    error_response = requests.Response()
    error_response.status_code = 401
    error_response._content = b"upstream detail"
    upstream.raise_for_status.side_effect = requests.HTTPError(response=error_response)
    with pytest.raises(storage.OllamaConnectionError) as exc:
        storage.fetch_ollama_models("http://localhost")
    assert "upstream detail" in str(exc.value)
    assert exc.value.user_message == "Ollama server returned error: 401"


def test_openrouter_pricing_and_endpoint(monkeypatch):
    get = Mock(
        return_value=response(
            {
                "data": [
                    {"id": "x", "pricing": {"prompt": "0.000002", "completion": "-1"}}
                ]
            }
        )
    )
    monkeypatch.setattr(storage.requests, "get", get)
    model = storage.fetch_openrouter_models("dummy-test-key")[0]
    get.assert_called_once()
    assert get.call_args.args[0] == "https://openrouter.ai/api/v1/models/user"
    assert get.call_args.kwargs["headers"]["Authorization"] == "Bearer dummy-test-key"
    assert get.call_args.kwargs["allow_redirects"] is False
    assert get.call_args.kwargs["timeout"] == 10
    assert model["input_price_per_1k"] == 0.002
    assert model["output_price_per_1k"] is None


def test_openrouter_default_excludes_multimodal_and_extra_cost(monkeypatch):
    entries = [
        {
            "id": "google/lyria-4",
            "architecture": {"output_modalities": ["text", "audio"]},
            "pricing": {"prompt": "0", "completion": "0", "request": "0.1"},
            "context_length": 1048576,
        },
        {
            "id": "request-priced",
            "architecture": {"output_modalities": ["text"]},
            "pricing": {"prompt": "0", "completion": "0", "request": "0.01"},
        },
        {
            "id": "free-text",
            "architecture": {"output_modalities": ["text"]},
            "pricing": {"prompt": "0", "completion": "0", "request": "0"},
        },
    ]
    monkeypatch.setattr(
        storage.requests, "get", Mock(return_value=response({"data": entries}))
    )
    lyria, request_priced, free = storage.fetch_openrouter_models("dummy-test-key")
    assert lyria["text_capable"] is False
    assert lyria["context_window"] == 1048576
    for model in (lyria, request_priced):
        assert model.get("input_price_per_1k") is None
        assert model.get("output_price_per_1k") is None
    assert free["input_price_per_1k"] == free["output_price_per_1k"] == 0
    assert select_default_model([lyria, request_priced, free]) == ("free-text", "price")
    assert select_default_model([request_priced, free]) == ("free-text", "price")


@pytest.mark.parametrize(
    "component",
    ["image", "audio", "web_search", "internal_reasoning", "input_cache_read"],
)
def test_openrouter_optional_pricing_keeps_token_prices(monkeypatch, component):
    entry = {
        "id": "chat",
        "pricing": {
            "prompt": "0.000001",
            "completion": "0.000002",
            component: "0.1",
            "overrides": [{"min_prompt_tokens": 200000, "prompt": "0.000002"}],
        },
    }
    monkeypatch.setattr(
        storage.requests, "get", Mock(return_value=response({"data": [entry]}))
    )
    model = storage.fetch_openrouter_models("dummy-test-key")[0]
    assert model["input_price_per_1k"] == pytest.approx(0.001)
    assert model["output_price_per_1k"] == pytest.approx(0.002)


def test_openrouter_malformed_request_fee_is_invalid(monkeypatch):
    entry = {"id": "x", "pricing": {"prompt": "0", "completion": "0", "request": "n/a"}}
    monkeypatch.setattr(
        storage.requests, "get", Mock(return_value=response({"data": [entry]}))
    )
    with pytest.raises(storage.ProviderValidationError):
        storage.fetch_openrouter_models("dummy-test-key")


@pytest.mark.parametrize("context", [None, 0, -1, 1.5, "1024", True])
def test_openrouter_invalid_context_and_id_classifier(monkeypatch, context):
    entry = {
        "id": "example/embedding",
        "context_length": context,
        "architecture": {"output_modalities": ["text"]},
    }
    monkeypatch.setattr(
        storage.requests, "get", Mock(return_value=response({"data": [entry]}))
    )
    model = storage.fetch_openrouter_models("dummy-test-key")[0]
    assert model["text_capable"] is False
    assert model["context_window"] == 0


@pytest.mark.parametrize(
    "model_id,output",
    [
        ("chat", ["text"]),
        ("chat", ["text", "audio"]),
        ("chat", ["video"]),
        ("chat", []),
        ("chat", None),
        ("embedding", ["text"]),
        ("embedding", None),
    ],
)
def test_openrouter_and_catalog_share_text_classification(
    monkeypatch, model_id, output
):
    from scripts.refresh_model_catalog import transform_model

    entry = {"id": model_id, "architecture": {"output_modalities": output}}
    monkeypatch.setattr(
        storage.requests, "get", Mock(return_value=response({"data": [entry]}))
    )
    live = storage.fetch_openrouter_models("dummy-test-key")[0]
    catalog = transform_model(
        {"id": model_id, "modalities": {"output": output}}, "openrouter"
    )
    assert live.get("text_capable") == catalog.get("text_capable")


def test_anthropic_invalid_first_page_reports_that_page(monkeypatch):
    first = response({"data": [{}], "has_more": True, "last_id": "next"})
    first.text = "first-page detail dummy-test-key"
    second = response({"data": [], "has_more": False})
    second.text = "second-page detail"
    get = Mock(side_effect=[first, second])
    monkeypatch.setattr(storage.requests, "get", get)
    with pytest.raises(storage.ProviderValidationError) as exc:
        storage.fetch_anthropic_models("dummy-test-key")
    assert "first-page detail" in str(exc.value)
    assert "dummy-test-key" not in str(exc.value)
    assert get.call_count == 1


def test_anthropic_pages_and_catalog_join(monkeypatch):
    catalog = [
        {
            "id": "known",
            "input_price_per_1k": 0.1,
            "output_price_per_1k": 0.2,
            "text_capable": True,
            "deprecated": True,
        }
    ]
    monkeypatch.setattr(storage, "get_models_for_provider", lambda _: catalog)
    get = Mock(
        side_effect=[
            response({"data": [{"id": "known"}], "has_more": True, "last_id": "known"}),
            response({"data": [{"id": "new"}], "has_more": False}),
        ]
    )
    monkeypatch.setattr(storage.requests, "get", get)
    known, new = storage.fetch_anthropic_models("dummy-test-key")
    assert known["input_price_per_1k"] == 0.1 and known["deprecated"] is True
    assert known["text_capable"] is True and "input_price_per_1k" not in new
    assert get.call_args.kwargs["params"] == {"after_id": "known"}


@pytest.mark.parametrize(
    "fetch,args",
    [
        (storage.fetch_ollama_models, ("http://169.254.169.254",)),
        (storage.fetch_vllm_models, ("http://169.254.169.254", "dummy-test-key")),
    ],
)
def test_metadata_endpoint_rejected(fetch, args, monkeypatch):
    monkeypatch.setattr(
        storage.socket,
        "getaddrinfo",
        lambda *args: [(2, 1, 0, "", ("169.254.169.254", 0))],
    )
    get = Mock()
    monkeypatch.setattr(storage.requests, "get", get)
    with pytest.raises(
        (storage.InvalidOllamaUrlError, storage.ProviderValidationError)
    ):
        fetch(*args)
    get.assert_not_called()


@pytest.fixture
def bedrock_session(monkeypatch):
    import boto3

    session = Mock()
    factory = Mock(return_value=session)
    monkeypatch.setattr(boto3, "Session", factory)
    return factory, session.client.return_value


def bedrock_summary(model_id, status="ACTIVE", output=None, inference=None):
    return {
        "modelId": model_id,
        "modelLifecycle": {"status": status},
        "outputModalities": output if output is not None else ["TEXT"],
        "inferenceTypesSupported": inference
        if inference is not None
        else ["ON_DEMAND"],
    }


@pytest.mark.parametrize("provider", ["openai", "anthropic", "bedrock"])
@pytest.mark.parametrize(
    "context,expected",
    [(8192, 8192), (0, 0), (-1, 0), (True, 0), ("8192", 0), (None, 0)],
)
def test_catalog_fetchers_preserve_valid_context(
    provider, context, expected, bedrock_session, monkeypatch
):
    _, client = bedrock_session
    client.list_foundation_models.return_value = {
        "modelSummaries": [bedrock_summary("known")]
    }
    monkeypatch.setattr(
        storage.requests,
        "get",
        Mock(return_value=response({"data": [{"id": "known"}]})),
    )
    monkeypatch.setattr(
        storage,
        "get_models_for_provider",
        lambda _: [{"id": "known", "context_window": context}],
    )
    if provider == "bedrock":
        models = storage.fetch_bedrock_models("us-east-1", profile_name="test")
    else:
        models = getattr(storage, f"fetch_{provider}_models")("dummy-test-key")
    assert models[0]["context_window"] == expected


@pytest.mark.parametrize("model_id", ["bge-m3", "vendor/e5-large-v2", "gte-large"])
@pytest.mark.parametrize("provider", ["ollama", "vllm"])
def test_dynamic_fetchers_skip_embedding_families(model_id, provider, monkeypatch):
    entries = (
        [{"name": model_id}, {"name": "chat"}]
        if provider == "ollama"
        else [{"id": model_id}, {"id": "chat"}]
    )
    monkeypatch.setattr(
        storage.requests,
        "get",
        Mock(
            return_value=response(
                {"models" if provider == "ollama" else "data": entries}
            )
        ),
    )
    if provider == "ollama":
        models = storage.fetch_ollama_models("http://localhost")
    else:
        models = storage.fetch_vllm_models("http://localhost", "dummy-test-key")
    assert models[0]["text_capable"] is False
    assert select_default_model(models) == ("chat", "first-text")


def test_bedrock_static_filter_and_catalog(bedrock_session, monkeypatch):
    factory, client = bedrock_session
    client.list_foundation_models.return_value = {
        "modelSummaries": [
            bedrock_summary("known"),
            bedrock_summary("unknown"),
            bedrock_summary("inactive", status="LEGACY"),
            bedrock_summary("image", output=["IMAGE"]),
            bedrock_summary("provisioned", inference=["PROVISIONED"]),
        ]
    }
    catalog = Mock(
        return_value=[
            {"id": "known", "input_price_per_1k": 0.1, "output_price_per_1k": 0.2}
        ]
    )
    monkeypatch.setattr(storage, "get_models_for_provider", catalog)
    known, unknown = storage.fetch_bedrock_models(
        "us-east-1", access_key="fake-access", secret_key="fake-secret", timeout=7
    )
    assert [known["id"], unknown["id"]] == ["known", "unknown"]
    assert known["input_price_per_1k"] == 0.1
    assert known["output_price_per_1k"] == 0.2
    assert "input_price_per_1k" not in unknown
    catalog.assert_called_once_with("bedrock")
    factory.assert_called_once_with(
        region_name="us-east-1",
        aws_access_key_id="fake-access",
        aws_secret_access_key="fake-secret",
    )
    args, kwargs = factory.return_value.client.call_args
    assert args == ("bedrock",)
    assert kwargs["config"].connect_timeout == kwargs["config"].read_timeout == 7
    client.list_foundation_models.assert_called_once_with()


@pytest.mark.parametrize(
    "field,value",
    [
        ("modelLifecycle", None),
        ("modelLifecycle", {}),
        ("outputModalities", None),
        ("outputModalities", "TEXT"),
        ("inferenceTypesSupported", None),
        ("inferenceTypesSupported", [None]),
        ("modelId", None),
    ],
)
def test_bedrock_malformed_nested_fields(bedrock_session, field, value):
    _, client = bedrock_session
    summary = bedrock_summary("model")
    summary[field] = value
    client.list_foundation_models.return_value = {"modelSummaries": [summary]}
    with pytest.raises(
        storage.ProviderValidationError, match="Invalid provider response"
    ) as exc:
        storage.fetch_bedrock_models(
            "us-east-1", access_key="fake-access", secret_key="fake-secret"
        )
    assert "fake-access" not in str(exc.value)
    assert "fake-secret" not in str(exc.value)


def test_bedrock_profile(bedrock_session):
    factory, client = bedrock_session
    client.list_foundation_models.return_value = {"modelSummaries": []}
    assert storage.fetch_bedrock_models("us-west-2", profile_name="work") == []
    factory.assert_called_once_with(profile_name="work", region_name="us-west-2")


@pytest.mark.parametrize(
    "kwargs",
    [
        {},
        {"access_key": "fake-access"},
        {"secret_key": "fake-secret"},
        {"profile_name": "work", "access_key": "fake-access"},
        {"profile_name": "work", "secret_key": "fake-secret"},
        {
            "profile_name": "work",
            "access_key": "fake-access",
            "secret_key": "fake-secret",
        },
    ],
)
def test_bedrock_invalid_auth(bedrock_session, kwargs):
    factory, _ = bedrock_session
    with pytest.raises(storage.ProviderValidationError):
        storage.fetch_bedrock_models("us-east-1", **kwargs)
    factory.assert_not_called()


def test_bedrock_access_denied_redacts_keys(bedrock_session):
    from botocore.exceptions import ClientError

    _, client = bedrock_session
    client.list_foundation_models.side_effect = ClientError(
        {
            "Error": {
                "Code": "AccessDeniedException",
                "Message": "Denied fake-access fake-secret",
            }
        },
        "ListFoundationModels",
    )
    with pytest.raises(storage.ProviderValidationError) as exc:
        storage.fetch_bedrock_models(
            "us-east-1", access_key="fake-access", secret_key="fake-secret"
        )
    assert "Denied" in str(exc.value)
    assert "fake-access" not in str(exc.value) and "fake-secret" not in str(exc.value)
    assert exc.value.__cause__ is None and exc.value.__suppress_context__


def test_bedrock_expired_sso(bedrock_session):
    from botocore.exceptions import SSOTokenLoadError

    _, client = bedrock_session
    client.list_foundation_models.side_effect = SSOTokenLoadError(
        error_msg="SSO session expired"
    )
    with pytest.raises(storage.ProviderValidationError, match="SSO session expired"):
        storage.fetch_bedrock_models("us-east-1", profile_name="work")


def test_bedrock_missing_sso_session(bedrock_session):
    from botocore.exceptions import SSOTokenLoadError

    factory, _ = bedrock_session
    factory.side_effect = SSOTokenLoadError(error_msg="SSO session missing")
    with pytest.raises(storage.ProviderValidationError, match="SSO session missing"):
        storage.fetch_bedrock_models("us-east-1", profile_name="work")


def test_provider_import_does_not_load_boto3():
    subprocess.run(
        [
            sys.executable,
            "-c",
            "import sys; import clawrium.core.providers; assert 'boto3' not in sys.modules",
        ],
        check=True,
    )


def test_openai_catalog_join_and_vllm_context(monkeypatch):
    monkeypatch.setattr(
        storage,
        "get_models_for_provider",
        lambda _: [{"id": "x", "input_price_per_1k": 0.3, "text_capable": False}],
    )
    get = Mock(return_value=response({"data": [{"id": "x", "max_model_len": 1234}]}))
    monkeypatch.setattr(storage.requests, "get", get)
    assert storage.fetch_openai_models("dummy-test-key")[0]["input_price_per_1k"] == 0.3
    assert (
        storage.fetch_vllm_models("http://localhost", "dummy-test-key")[0][
            "context_window"
        ]
        == 1234
    )


def test_uncatalogued_live_embedding_is_not_default(monkeypatch):
    monkeypatch.setattr(storage, "get_models_for_provider", lambda _: [])
    get = Mock(
        return_value=response(
            {"data": [{"id": "text-embedding-9-small"}, {"id": "gpt-new-chat"}]}
        )
    )
    monkeypatch.setattr(storage.requests, "get", get)
    models = storage.fetch_openai_models("dummy-test-key")
    assert models[0]["text_capable"] is False
    assert "text_capable" not in models[1]
    assert select_default_model(models)[0] == "gpt-new-chat"


@pytest.mark.parametrize("value", [True, "4096", 4096.0, 0, -1, None])
def test_vllm_context_window_requires_positive_int(monkeypatch, value):
    get = Mock(return_value=response({"data": [{"id": "x", "max_model_len": value}]}))
    monkeypatch.setattr(storage.requests, "get", get)
    model = storage.fetch_vllm_models("http://localhost", "dummy-test-key")[0]
    assert model["context_window"] == 0


@pytest.fixture
def provider_home(tmp_path, monkeypatch):
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path))
    from clawrium.core.config import get_config_dir

    return get_config_dir()


def test_create_provider_api_key_and_metadata(provider_home):
    from clawrium.core.providers import create_provider

    record = {
        "name": "example",
        "type": "openai-api-key",
        "available_models": [{"id": "m"}],
        "available_models_cached_at": "today",
        "selected_via": "price",
    }
    create_provider(record, api_key="dummy-key")
    assert storage.get_provider("example") == record
    assert storage.get_provider_api_key("example") == "dummy-key"


def test_create_provider_aws(provider_home):
    storage.create_provider(
        {"name": "example", "type": "bedrock-access-keys"},
        aws_credentials=("dummy-access", "dummy-secret"),
    )
    assert storage.get_provider("example")["type"] == "bedrock-access-keys"
    assert storage.get_provider_aws_credentials("example") == (
        "dummy-access",
        "dummy-secret",
    )


@pytest.mark.parametrize("failure", ["duplicate", "api", "aws", "record"])
@pytest.mark.parametrize("existing_file", [False, True])
@pytest.mark.parametrize("existing_secrets", [False, True])
def test_create_provider_failure_restores_state(
    provider_home, monkeypatch, failure, existing_file, existing_secrets
):
    from clawrium.core import secrets

    if existing_file or failure == "duplicate":
        storage.add_provider({"name": "example" if failure == "duplicate" else "other"})
    if existing_secrets:
        storage.set_provider_api_key("example", "old-api")
        storage.set_provider_aws_credentials("example", "old-access", "old-secret")
    before = secrets.load_secrets()
    path = provider_home / storage.PROVIDERS_FILE
    original = path.read_bytes() if path.exists() else None
    error = RuntimeError("simulated failure")
    kwargs = {"api_key": "new-api"}
    if failure == "api":
        monkeypatch.setattr(storage, "set_provider_api_key", Mock(side_effect=error))
    elif failure == "aws":
        kwargs = {"aws_credentials": ("new-access", "new-secret")}
        setter = secrets.set_instance_secret

        def fail_second(instance, key, value, description=""):
            if key == "AWS_SECRET_ACCESS_KEY":
                raise error
            return setter(instance, key, value, description)

        monkeypatch.setattr(secrets, "set_instance_secret", fail_second)
    elif failure == "record":
        monkeypatch.setattr(storage, "_save_providers_atomic", Mock(side_effect=error))
    expected = (
        storage.DuplicateProviderError if failure == "duplicate" else RuntimeError
    )
    ptype = "bedrock-access-keys" if failure == "aws" else "openai-api-key"
    with pytest.raises(expected) as exc:
        storage.create_provider({"name": "example", "type": ptype}, **kwargs)
    if failure != "duplicate":
        assert exc.value is error
        assert not getattr(exc.value, "__notes__", [])
    assert (path.read_bytes() if path.exists() else None) == original
    assert secrets.load_secrets() == before


@pytest.mark.parametrize("existing_file", [False, True])
def test_create_provider_rollback_failure_notes_original(
    provider_home, monkeypatch, existing_file
):
    from clawrium.core import secrets

    if existing_file:
        storage.add_provider({"name": "other"})
    storage.set_provider_api_key("example", "old-api")
    path = provider_home / storage.PROVIDERS_FILE
    before = path.read_bytes() if path.exists() else None
    original = RuntimeError("record write failed")
    monkeypatch.setattr(storage, "_save_providers_atomic", Mock(side_effect=original))
    save_secrets = secrets._save_secrets_atomic
    calls = 0

    def fail_rollback(*args, **kwargs):
        nonlocal calls
        calls += 1
        if calls == 2:
            raise RuntimeError("rollback detail")
        return save_secrets(*args, **kwargs)

    monkeypatch.setattr(secrets, "_save_secrets_atomic", fail_rollback)
    with pytest.raises(RuntimeError) as exc:
        storage.create_provider(
            {"name": "example", "type": "openai-api-key"}, api_key="new-api"
        )
    assert exc.value is original
    assert calls == 2
    (note,) = exc.value.__notes__
    assert "example" in note and "stored credentials may have changed" in note
    assert "set them again" in note
    assert all(text not in note for text in ("old-api", "new-api", "rollback detail"))
    assert (path.read_bytes() if path.exists() else None) == before


@pytest.mark.parametrize("fetch,args,key", FETCHERS[:4])
def test_percent_encoded_credential_is_redacted(fetch, args, key, monkeypatch):
    from urllib.parse import quote

    secret = "dummy/te+st=key"
    args = tuple(secret if a == "dummy-test-key" else a for a in args)
    http_response = requests.Response()
    http_response.status_code = 401
    http_response._content = f"bad key {quote(secret, safe='')}".encode()
    upstream = response({})
    upstream.raise_for_status.side_effect = requests.HTTPError(response=http_response)
    monkeypatch.setattr(storage.requests, "get", Mock(return_value=upstream))
    with pytest.raises(storage.ProviderValidationError) as exc:
        fetch(*args)
    message = str(exc.value)
    assert "bad key" in message
    assert secret not in message
    assert quote(secret, safe="") not in message
    assert quote(secret, safe="").lower() not in message


def test_openrouter_negative_request_fee_is_variable(monkeypatch):
    entry = {
        "id": "variable",
        "pricing": {"prompt": "0.000001", "completion": "0.000002", "request": "-1"},
    }
    monkeypatch.setattr(
        storage.requests, "get", Mock(return_value=response({"data": [entry]}))
    )
    model = storage.fetch_openrouter_models("dummy-test-key")[0]
    assert model["input_price_per_1k"] is None
    assert model["output_price_per_1k"] is None


@pytest.mark.parametrize(
    "architecture",
    [
        "text->text",
        {"output_modalities": "text"},
        {"output_modalities": ["text", 1]},
        {"output_modalities": [""]},
    ],
)
def test_openrouter_malformed_architecture_is_invalid(monkeypatch, architecture):
    entry = {"id": "x", "architecture": architecture}
    monkeypatch.setattr(
        storage.requests, "get", Mock(return_value=response({"data": [entry]}))
    )
    with pytest.raises(storage.ProviderValidationError):
        storage.fetch_openrouter_models("dummy-test-key")


def test_fully_percent_encoded_credential_is_redacted():
    secret = "ab/+="
    encoded = "".join(f"%{ord(c):02X}" for c in secret)
    for text in (encoded, encoded.lower(), "a%62/%2B="):
        redacted = storage._redact_response(f"x {text} y", secret)
        assert text not in redacted and secret not in redacted


@pytest.mark.parametrize("fetch,args,key", FETCHERS[:4])
def test_fully_percent_encoded_credential_in_upstream_error(
    fetch, args, key, monkeypatch
):
    secret = "sk-live-Ab9/+="
    args = tuple(secret if a == "dummy-test-key" else a for a in args)
    encoded = "".join(f"%{ord(c):02X}" for c in secret)
    http_response = requests.Response()
    http_response.status_code = 401
    http_response._content = f"bad key {encoded} / {encoded.lower()}".encode()
    upstream = response({})
    upstream.raise_for_status.side_effect = requests.HTTPError(response=http_response)
    monkeypatch.setattr(storage.requests, "get", Mock(return_value=upstream))
    with pytest.raises(storage.ProviderValidationError) as exc:
        fetch(*args)
    message = str(exc.value)
    assert "bad key" in message
    assert secret not in message
    assert encoded not in message and encoded.lower() not in message


# --- #1083 PR B: same-name re-registration over a removed provider type ---


def _legacy(provider_home, *records):
    provider_home.mkdir(parents=True, exist_ok=True)
    path = provider_home / storage.PROVIDERS_FILE
    path.write_text(json.dumps(list(records)))
    return path


def _stored_records(provider_home):
    return json.loads((provider_home / storage.PROVIDERS_FILE).read_text())


def test_reregister_reuses_stored_api_key_and_backs_up_once(provider_home):
    from clawrium.core import secrets

    path = _legacy(
        provider_home,
        {"name": "first", "type": "ollama", "endpoint": "http://h:11434"},
        {
            "name": "router",
            "type": "openrouter",
            "default_model": "m",
            "created_at": "t0",
        },
    )
    storage.set_provider_api_key("router", "stored-key")
    original = path.read_bytes()
    secrets_before = secrets.load_secrets()

    storage.create_provider(
        {"name": "router", "type": "openrouter-api-key", "created_at": "t1"}
    )

    records = _stored_records(provider_home)
    assert [r["name"] for r in records] == ["first", "router"]
    assert records[1]["type"] == "openrouter-api-key"
    assert records[1]["default_model"] == "m"
    assert records[1]["created_at"] == "t0"
    assert storage.get_provider_api_key("router") == "stored-key"
    assert secrets.load_secrets() == secrets_before
    backup = provider_home / "providers.json.pre-1070.bak"
    assert backup.read_bytes() == original
    assert stat.S_IMODE(backup.stat().st_mode) == 0o600

    # A second replacement never overwrites the first backup.
    _legacy(provider_home, *records, {"name": "other", "type": "anthropic"})
    storage.set_provider_api_key("other", "other-key")
    storage.create_provider({"name": "other", "type": "anthropic-api-key"})
    assert backup.read_bytes() == original


def test_reregister_litellm_as_vllm_reuses_endpoint_and_settings(provider_home):
    _legacy(
        provider_home,
        {
            "name": "proxy",
            "type": "litellm",
            "endpoint": "http://proxy:4000",
            "default_model": "qwen",
            "context_window": 131072,
        },
    )
    storage.set_provider_api_key("proxy", "proxy-key")
    storage.create_provider({"name": "proxy", "type": "vllm"})
    record = storage.get_provider("proxy")
    assert record["type"] == "vllm"
    assert record["endpoint"] == "http://proxy:4000"
    assert record["default_model"] == "qwen"
    assert record["context_window"] == 131072
    assert storage.get_provider_api_key("proxy") == "proxy-key"


def test_reregister_bedrock_reuses_static_keys_and_region(provider_home):
    _legacy(provider_home, {"name": "aws", "type": "bedrock", "region": "eu-west-1"})
    storage.set_provider_aws_credentials("aws", "stored-access", "stored-secret")
    storage.create_provider({"name": "aws", "type": "bedrock-access-keys"})
    record = storage.get_provider("aws")
    assert record["type"] == "bedrock-access-keys"
    assert record["region"] == "eu-west-1"
    assert storage.get_provider_aws_credentials("aws") == (
        "stored-access",
        "stored-secret",
    )


def test_reregister_bedrock_sso_reuses_profile_settings(provider_home):
    sso = {
        "aws_profile": "p",
        "region": "us-east-1",
        "sso_start_url": "https://example.awsapps.com/start",
        "sso_region": "us-east-1",
        "sso_account_id": "123456789012",
        "sso_role_name": "Role",
    }
    _legacy(
        provider_home,
        {"name": "sso", "type": "bedrock", "credential_source": "aws-sso", **sso},
    )
    storage.create_provider({"name": "sso", "type": "bedrock-sso"})
    record = storage.get_provider("sso")
    assert record["type"] == "bedrock-sso"
    assert {key: record[key] for key in sso} == sso


def test_create_over_current_type_is_still_duplicate(provider_home):
    _legacy(provider_home, {"name": "router", "type": "openrouter-api-key"})
    storage.set_provider_api_key("router", "stored-key")
    with pytest.raises(storage.DuplicateProviderError):
        storage.create_provider({"name": "router", "type": "openrouter-api-key"})
    assert not (provider_home / "providers.json.pre-1070.bak").exists()


def test_reregister_without_any_credential_is_rejected(provider_home):
    path = _legacy(provider_home, {"name": "router", "type": "openrouter"})
    original = path.read_bytes()
    with pytest.raises(storage.ProviderValidationError, match="API key"):
        storage.create_provider({"name": "router", "type": "openrouter-api-key"})
    assert path.read_bytes() == original


def test_failed_reregister_restores_old_record_and_secrets(provider_home, monkeypatch):
    from clawrium.core import secrets

    path = _legacy(provider_home, {"name": "router", "type": "openrouter"})
    storage.set_provider_api_key("router", "old-key")
    original = path.read_bytes()
    before = secrets.load_secrets()
    error = RuntimeError("record write failed")
    monkeypatch.setattr(storage, "_save_providers_atomic", Mock(side_effect=error))
    with pytest.raises(RuntimeError) as exc:
        storage.create_provider(
            {"name": "router", "type": "openrouter-api-key"}, api_key="new-key"
        )
    assert exc.value is error
    assert path.read_bytes() == original
    assert secrets.load_secrets() == before


@pytest.mark.parametrize(
    "record,expected",
    [
        ({"type": "openai"}, "openai-api-key"),
        ({"type": "anthropic"}, "anthropic-api-key"),
        ({"type": "openrouter"}, "openrouter-api-key"),
        ({"type": "litellm"}, "vllm"),
        ({"type": "claude-oauth"}, "claude-code-oauth"),
        ({"type": "openai-codex"}, "codex-oauth"),
        ({"type": "bedrock", "credential_source": "aws-sso"}, "bedrock-sso"),
        ({"type": "zai"}, None),
        ({"type": "vertex"}, None),
        ({"type": "opencode"}, None),
        ({"type": "opencode-go"}, None),
    ],
)
def test_legacy_provider_message_names_the_replacement(record, expected):
    record = {"name": "p", **record}
    assert storage.is_legacy_provider_type(record["type"])
    message = storage.legacy_provider_message(record)
    if expected is None:
        assert "no longer supported" in message
    else:
        assert f"{expected!r}" in message and "same name" in message


def test_legacy_bedrock_without_keys_suggests_both_new_types(provider_home):
    message = storage.legacy_provider_message({"name": "aws", "type": "bedrock"})
    assert "bedrock-access-keys" in message and "bedrock-sso" in message


def test_legacy_record_still_loads_and_deletes(provider_home):
    _legacy(provider_home, {"name": "z", "type": "zai"})
    assert storage.get_provider("z") == {"name": "z", "type": "zai"}
    assert storage.remove_provider("z") is True
    assert storage.get_provider("z") is None
