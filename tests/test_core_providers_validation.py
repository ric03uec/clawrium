"""Mocked live-provider discovery tests."""

from unittest.mock import Mock

import pytest
import requests

from clawrium.core.providers import storage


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
    assert get.call_args.args[0] == "https://openrouter.ai/api/v1/models/user"
    assert model["input_price_per_1k"] == 0.002
    assert model["output_price_per_1k"] is None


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
