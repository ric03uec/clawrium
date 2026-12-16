"""Tests for the topology route's provider_endpoint enrichment."""

import pytest

from clawrium.core.health import ClawStatus
from clawrium.core.keys import public_key_metadata
from clawrium.gui.routes import topology as topology_mod


def _make_agent(
    agent_key: str,
    *,
    host: str = "wolf-i",
    agent_type: str = "openclaw",
    provider: str | None = "clawctl-bedrock",
    provider_type: str | None = "bedrock",
):
    return {
        "agent_key": agent_key,
        "agent_name": agent_key,
        "agent_type": agent_type,
        "host": host,
        "host_alias": host,
        "version": "1.0.0",
        "status": ClawStatus.RUNNING,
        "model": "model-x",
        "uptime": "1m",
        "provider": provider,
        "provider_type": provider_type,
    }


def _make_host(hostname: str = "wolf-i"):
    return {
        "hostname": hostname,
        "alias": hostname,
        "user": "alice",
        "addresses": [],
        "key_id": "key-1",
        "agents": {},
    }


def _stub_get_fleet_data(agents, summary=None):
    summary = summary or {"total": len(agents), "running": len(agents), "hosts": 1}

    def _inner(_filter):
        return agents, summary

    return _inner


def test_provider_endpoint_attached_when_provider_has_endpoint(monkeypatch):
    agents = [_make_agent("a1", provider="local-inx", provider_type="ollama")]
    hosts = [_make_host()]
    providers = [
        {"name": "local-inx", "type": "ollama", "endpoint": "http://10.0.0.5:11434"}
    ]

    monkeypatch.setattr(
        topology_mod, "get_fleet_data_local", _stub_get_fleet_data(agents)
    )
    monkeypatch.setattr(topology_mod, "load_hosts_safe", lambda: hosts)
    monkeypatch.setattr(topology_mod, "load_providers", lambda: providers)

    import asyncio

    result = asyncio.run(topology_mod.get_topology())

    agent_payload = result["hosts"][0]["agents"][0]
    assert agent_payload["provider"] == "local-inx"
    assert agent_payload["provider_type"] == "ollama"
    assert agent_payload["provider_endpoint"] == "http://10.0.0.5:11434"


def test_provider_endpoint_is_none_for_provider_without_endpoint(monkeypatch):
    agents = [_make_agent("a1", provider="clawctl-bedrock", provider_type="bedrock")]
    hosts = [_make_host()]
    providers = [{"name": "clawctl-bedrock", "type": "bedrock"}]

    monkeypatch.setattr(
        topology_mod, "get_fleet_data_local", _stub_get_fleet_data(agents)
    )
    monkeypatch.setattr(topology_mod, "load_hosts_safe", lambda: hosts)
    monkeypatch.setattr(topology_mod, "load_providers", lambda: providers)

    import asyncio

    result = asyncio.run(topology_mod.get_topology())

    assert result["hosts"][0]["agents"][0]["provider_endpoint"] is None


def test_provider_endpoint_is_none_for_unconfigured_agent(monkeypatch):
    agents = [_make_agent("a1", provider=None, provider_type=None)]
    hosts = [_make_host()]

    monkeypatch.setattr(
        topology_mod, "get_fleet_data_local", _stub_get_fleet_data(agents)
    )
    monkeypatch.setattr(topology_mod, "load_hosts_safe", lambda: hosts)
    monkeypatch.setattr(topology_mod, "load_providers", lambda: [])

    import asyncio

    result = asyncio.run(topology_mod.get_topology())

    payload = result["hosts"][0]["agents"][0]
    assert payload["provider"] is None
    assert payload["provider_endpoint"] is None


def test_load_provider_endpoints_returns_empty_when_corrupted(monkeypatch):
    from clawrium.core.providers.storage import ProvidersFileCorruptedError

    def boom():
        raise ProvidersFileCorruptedError("bad json")

    monkeypatch.setattr(topology_mod, "load_providers", boom)
    assert topology_mod._load_provider_endpoints() == {}


def test_load_provider_endpoints_returns_empty_on_permission_error(monkeypatch):
    def boom():
        raise PermissionError("no read")

    monkeypatch.setattr(topology_mod, "load_providers", boom)
    assert topology_mod._load_provider_endpoints() == {}


def test_load_provider_endpoints_returns_empty_on_os_error(monkeypatch):
    def boom():
        raise OSError("disk error")

    monkeypatch.setattr(topology_mod, "load_providers", boom)
    assert topology_mod._load_provider_endpoints() == {}


def test_load_provider_endpoints_normalizes_empty_string_to_none(monkeypatch):
    monkeypatch.setattr(
        topology_mod,
        "load_providers",
        lambda: [{"name": "weird", "type": "ollama", "endpoint": ""}],
    )
    assert topology_mod._load_provider_endpoints() == {"weird": None}


def test_get_topology_assigns_agents_to_correct_hosts(monkeypatch):
    agents = [
        _make_agent("a1", host="wolf-i"),
        _make_agent("b1", host="wolf-ii"),
    ]
    hosts = [_make_host("wolf-i"), _make_host("wolf-ii")]
    monkeypatch.setattr(
        topology_mod,
        "get_fleet_data_local",
        _stub_get_fleet_data(agents, {"total": 2, "running": 2, "hosts": 2}),
    )
    monkeypatch.setattr(topology_mod, "load_hosts_safe", lambda: hosts)
    monkeypatch.setattr(topology_mod, "load_providers", lambda: [])

    import asyncio

    result = asyncio.run(topology_mod.get_topology())

    by_host = {h["hostname"]: h for h in result["hosts"]}
    assert [a["agent_key"] for a in by_host["wolf-i"]["agents"]] == ["a1"]
    assert [a["agent_key"] for a in by_host["wolf-ii"]["agents"]] == ["b1"]


def test_load_provider_endpoints_normalizes_whitespace_to_none(monkeypatch):
    monkeypatch.setattr(
        topology_mod,
        "load_providers",
        lambda: [{"name": "weird", "type": "ollama", "endpoint": "   "}],
    )
    assert topology_mod._load_provider_endpoints() == {"weird": None}


def test_host_includes_hardware_block_when_present(monkeypatch):
    agents = [_make_agent("a1")]
    host = _make_host()
    host["hardware"] = {
        "architecture": "aarch64",
        "processor_cores": 32,
        "memtotal_mb": 65536,
        "gpu": {"present": True, "vendor": "nvidia", "error": None},
        "product_name": "DGX Spark",
        "system_vendor": "nvidia",
    }

    monkeypatch.setattr(
        topology_mod, "get_fleet_data_local", _stub_get_fleet_data(agents)
    )
    monkeypatch.setattr(topology_mod, "load_hosts_safe", lambda: [host])
    monkeypatch.setattr(topology_mod, "load_providers", lambda: [])

    import asyncio

    result = asyncio.run(topology_mod.get_topology())

    hw = result["hosts"][0]["hardware"]
    assert hw is not None
    assert hw["architecture"] == "aarch64"
    assert hw["cores"] == 32
    assert hw["memtotal_mb"] == 65536
    assert hw["gpu"] == {"present": True, "vendor": "nvidia", "error": None}
    assert hw["product_name"] == "DGX Spark"
    assert hw["system_vendor"] == "nvidia"


def test_host_hardware_is_null_when_absent(monkeypatch):
    agents = [_make_agent("a1")]
    monkeypatch.setattr(
        topology_mod, "get_fleet_data_local", _stub_get_fleet_data(agents)
    )
    monkeypatch.setattr(topology_mod, "load_hosts_safe", lambda: [_make_host()])
    monkeypatch.setattr(topology_mod, "load_providers", lambda: [])

    import asyncio

    result = asyncio.run(topology_mod.get_topology())

    assert result["hosts"][0]["hardware"] is None


def test_host_hardware_gpu_defaults_when_only_partial(monkeypatch):
    agents = [_make_agent("a1")]
    host = _make_host()
    host["hardware"] = {"architecture": "x86_64"}

    monkeypatch.setattr(
        topology_mod, "get_fleet_data_local", _stub_get_fleet_data(agents)
    )
    monkeypatch.setattr(topology_mod, "load_hosts_safe", lambda: [host])
    monkeypatch.setattr(topology_mod, "load_providers", lambda: [])

    import asyncio

    result = asyncio.run(topology_mod.get_topology())

    hw = result["hosts"][0]["hardware"]
    assert hw["architecture"] == "x86_64"
    assert hw["gpu"] == {"present": False, "vendor": None, "error": None}
    assert hw["product_name"] is None
    assert hw["system_vendor"] is None


def test_provider_endpoint_is_none_when_provider_not_in_providers_file(monkeypatch):
    agents = [_make_agent("a1", provider="ghost", provider_type="ollama")]
    hosts = [_make_host()]
    providers = [
        {"name": "local-inx", "type": "ollama", "endpoint": "http://10.0.0.5:11434"}
    ]

    monkeypatch.setattr(
        topology_mod, "get_fleet_data_local", _stub_get_fleet_data(agents)
    )
    monkeypatch.setattr(topology_mod, "load_hosts_safe", lambda: hosts)
    monkeypatch.setattr(topology_mod, "load_providers", lambda: providers)

    import asyncio

    result = asyncio.run(topology_mod.get_topology())

    payload = result["hosts"][0]["agents"][0]
    assert payload["provider"] == "ghost"
    assert payload["provider_endpoint"] is None


def test_provider_accelerator_vendor_defaults_to_nvidia_for_ollama(monkeypatch):
    """Stored ollama records without accelerator_vendor default to 'nvidia'."""
    agents = [_make_agent("a1", provider="local-inx", provider_type="ollama")]
    hosts = [_make_host()]
    providers = [
        {"name": "local-inx", "type": "ollama", "endpoint": "http://10.0.0.5:11434"}
    ]

    monkeypatch.setattr(
        topology_mod, "get_fleet_data_local", _stub_get_fleet_data(agents)
    )
    monkeypatch.setattr(topology_mod, "load_hosts_safe", lambda: hosts)
    monkeypatch.setattr(topology_mod, "load_providers", lambda: providers)

    import asyncio

    result = asyncio.run(topology_mod.get_topology())

    assert result["hosts"][0]["agents"][0]["provider_accelerator_vendor"] == "nvidia"


def test_provider_accelerator_vendor_respects_explicit_amd(monkeypatch):
    """Explicit accelerator_vendor='amd' surfaces unchanged."""
    agents = [_make_agent("a1", provider="local-inx", provider_type="ollama")]
    hosts = [_make_host()]
    providers = [
        {
            "name": "local-inx",
            "type": "ollama",
            "endpoint": "http://10.0.0.5:11434",
            "accelerator_vendor": "amd",
        }
    ]

    monkeypatch.setattr(
        topology_mod, "get_fleet_data_local", _stub_get_fleet_data(agents)
    )
    monkeypatch.setattr(topology_mod, "load_hosts_safe", lambda: hosts)
    monkeypatch.setattr(topology_mod, "load_providers", lambda: providers)

    import asyncio

    result = asyncio.run(topology_mod.get_topology())

    assert result["hosts"][0]["agents"][0]["provider_accelerator_vendor"] == "amd"


def test_provider_accelerator_vendor_none_for_cloud_providers(monkeypatch):
    """Non-local providers (e.g. bedrock) have no accelerator vendor."""
    agents = [_make_agent("a1", provider="clawctl-bedrock", provider_type="bedrock")]
    hosts = [_make_host()]
    providers = [{"name": "clawctl-bedrock", "type": "bedrock"}]

    monkeypatch.setattr(
        topology_mod, "get_fleet_data_local", _stub_get_fleet_data(agents)
    )
    monkeypatch.setattr(topology_mod, "load_hosts_safe", lambda: hosts)
    monkeypatch.setattr(topology_mod, "load_providers", lambda: providers)

    import asyncio

    result = asyncio.run(topology_mod.get_topology())

    assert result["hosts"][0]["agents"][0]["provider_accelerator_vendor"] is None


def test_load_provider_accelerator_vendors_handles_corrupted_file(monkeypatch):
    from clawrium.core.providers.storage import ProvidersFileCorruptedError

    def boom():
        raise ProvidersFileCorruptedError("bad json")

    monkeypatch.setattr(topology_mod, "load_providers", boom)
    assert topology_mod._load_provider_accelerator_vendors() == {}


def _topo(monkeypatch, host):
    import asyncio
    monkeypatch.setattr(topology_mod, "get_fleet_data_local", _stub_get_fleet_data([]))
    monkeypatch.setattr(topology_mod, "load_hosts_safe", lambda: [host])
    monkeypatch.setattr(topology_mod, "load_providers", lambda: [])
    return asyncio.run(topology_mod.get_topology())["hosts"][0]


def test_host_status_ready_when_last_seen_set(monkeypatch):
    ts = "2026-12-10T12:00:00Z"
    h = _topo(monkeypatch, {**_make_host(), "metadata": {"last_seen": ts}})
    assert h["status"] == "ready" and h["last_seen"] == ts


def test_host_status_pending_when_last_seen_absent(monkeypatch):
    h = _topo(monkeypatch, {**_make_host(), "metadata": {"last_seen": None}})
    assert h["status"] == "pending" and h["last_seen"] is None


def test_host_metadata_rejects_invalid_labels_and_timestamp(monkeypatch):
    h = _topo(monkeypatch, {**_make_host(), "metadata": {"last_seen": "invalid", "labels": ["not a map"]}})
    assert h["status"] == "pending"
    assert h["last_seen"] is None
    assert h["labels"] == {}


def test_host_gpu_error_omits_internal_diagnostics(monkeypatch):
    host = {**_make_host(), "hardware": {"gpu": {"present": False, "error": "/tmp/probe-driver.log"}}}
    h = _topo(monkeypatch, host)
    assert h["hardware"]["gpu"]["error"] == "GPU detection failed."


# A known ed25519 public key string used as a fixture across SSH-metadata tests.
_FIXTURE_ED25519_PUB = (
    "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIB7k1d/fBYIng/8UK8ZJVpboCSPxmNSwlPCOeLkGA6D+ clawrium"
)
_FIXTURE_ED25519_FP = "SHA256:FXcph1SvAQh0tabSN8GVpDUkA0NWJLTHthDA65GOok0"


def test_host_ssh_key_metadata_populated_from_fixture_key(monkeypatch):
    """Topology includes key type and fingerprint when a valid public key exists."""
    host = {**_make_host(), "key_id": "wolf-i-key"}
    monkeypatch.setattr(topology_mod, "get_fleet_data_local", _stub_get_fleet_data([]))
    monkeypatch.setattr(topology_mod, "load_hosts_safe", lambda: [host])
    monkeypatch.setattr(topology_mod, "load_providers", lambda: [])
    monkeypatch.setattr(topology_mod, "read_public_key", lambda _key_id: _FIXTURE_ED25519_PUB)

    import asyncio

    result = asyncio.run(topology_mod.get_topology())
    h = result["hosts"][0]

    assert h["ssh_key_type"] == "ed25519"
    assert h["ssh_key_fingerprint"] == _FIXTURE_ED25519_FP
    assert h["has_key"] is True


def test_host_ssh_key_metadata_empty_for_legacy_record_without_key(monkeypatch):
    """Legacy host records with no key_id return empty ssh_key_type and fingerprint."""
    host = {**_make_host(), "key_id": None}
    monkeypatch.setattr(topology_mod, "get_fleet_data_local", _stub_get_fleet_data([]))
    monkeypatch.setattr(topology_mod, "load_hosts_safe", lambda: [host])
    monkeypatch.setattr(topology_mod, "load_providers", lambda: [])

    import asyncio

    result = asyncio.run(topology_mod.get_topology())
    h = result["hosts"][0]

    assert h["ssh_key_type"] == ""
    assert h["ssh_key_fingerprint"] == ""
    assert h["has_key"] is False


def test_host_labels_included_in_topology(monkeypatch):
    """Host labels from metadata.labels are surfaced in the topology response."""
    host = {
        **_make_host(),
        "metadata": {"labels": {"env": "prod", "region": "us-west"}},
    }
    monkeypatch.setattr(topology_mod, "get_fleet_data_local", _stub_get_fleet_data([]))
    monkeypatch.setattr(topology_mod, "load_hosts_safe", lambda: [host])
    monkeypatch.setattr(topology_mod, "load_providers", lambda: [])
    monkeypatch.setattr(topology_mod, "read_public_key", lambda _key_id: None)

    import asyncio

    result = asyncio.run(topology_mod.get_topology())
    h = result["hosts"][0]

    assert h["labels"] == {"env": "prod", "region": "us-west"}


def test_host_labels_empty_dict_when_absent(monkeypatch):
    """Hosts without labels return an empty dict, not None."""
    monkeypatch.setattr(topology_mod, "get_fleet_data_local", _stub_get_fleet_data([]))
    monkeypatch.setattr(topology_mod, "load_hosts_safe", lambda: [_make_host()])
    monkeypatch.setattr(topology_mod, "load_providers", lambda: [])
    monkeypatch.setattr(topology_mod, "read_public_key", lambda _key_id: None)

    import asyncio

    result = asyncio.run(topology_mod.get_topology())
    h = result["hosts"][0]

    assert h["labels"] == {}


def test_host_labels_empty_dict_when_null_in_metadata(monkeypatch):
    """metadata.labels=None (null in JSON) must not propagate as None to callers."""
    host = {**_make_host(), "metadata": {"labels": None}}
    monkeypatch.setattr(topology_mod, "get_fleet_data_local", _stub_get_fleet_data([]))
    monkeypatch.setattr(topology_mod, "load_hosts_safe", lambda: [host])
    monkeypatch.setattr(topology_mod, "load_providers", lambda: [])
    monkeypatch.setattr(topology_mod, "read_public_key", lambda _key_id: None)

    import asyncio

    result = asyncio.run(topology_mod.get_topology())
    assert result["hosts"][0]["labels"] == {}


def test_read_public_key_called_with_key_id(monkeypatch):
    """Topology passes the host's key_id to read_public_key, not the hostname."""
    captured = []
    host = {**_make_host(), "key_id": "stored-key-id"}
    monkeypatch.setattr(topology_mod, "get_fleet_data_local", _stub_get_fleet_data([]))
    monkeypatch.setattr(topology_mod, "load_hosts_safe", lambda: [host])
    monkeypatch.setattr(topology_mod, "load_providers", lambda: [])

    def _capture(key_id):
        captured.append(key_id)
        return None

    monkeypatch.setattr(topology_mod, "read_public_key", _capture)

    import asyncio

    asyncio.run(topology_mod.get_topology())
    assert captured == ["stored-key-id"]


def test_ssh_metadata_empty_when_read_public_key_raises(monkeypatch):
    """A key-read exception must not propagate; topology still returns all hosts."""
    host = {**_make_host(), "key_id": "bad-key"}
    monkeypatch.setattr(topology_mod, "get_fleet_data_local", _stub_get_fleet_data([]))
    monkeypatch.setattr(topology_mod, "load_hosts_safe", lambda: [host])
    monkeypatch.setattr(topology_mod, "load_providers", lambda: [])
    monkeypatch.setattr(topology_mod, "read_public_key", lambda _: (_ for _ in ()).throw(OSError("disk error")))

    import asyncio

    result = asyncio.run(topology_mod.get_topology())
    h = result["hosts"][0]
    assert h["ssh_key_type"] == ""
    assert h["ssh_key_fingerprint"] == ""


# --- public_key_metadata unit tests ---

@pytest.mark.parametrize("bad_input", [
    "",
    "   ",
    "ssh-ed25519",             # only one token, no blob
    "ssh-ed25519 !!!BAD!!!",   # invalid base64
])
def test_public_key_metadata_returns_empty_for_malformed_input(bad_input):
    assert public_key_metadata(bad_input) == ("", "")


def test_public_key_metadata_returns_empty_for_mismatched_wire_algo():
    """Blob whose wire-format algorithm differs from the textual token is rejected."""
    # Build a blob that claims ssh-rsa in the wire format but wrap with ssh-ed25519
    import base64
    import struct

    wire_algo = b"ssh-rsa"
    blob = struct.pack(">I", len(wire_algo)) + wire_algo + b"\x00" * 32
    blob_b64 = base64.b64encode(blob).decode()
    result = public_key_metadata(f"ssh-ed25519 {blob_b64}")
    assert result == ("", "")


def test_public_key_metadata_valid_key_with_comment():
    """Comment field after the blob is ignored; type and fingerprint are correct."""
    key_type, fp = public_key_metadata(_FIXTURE_ED25519_PUB)
    assert key_type == "ed25519"
    assert fp == _FIXTURE_ED25519_FP


def test_public_key_metadata_valid_key_without_comment():
    """Key string with no comment field (just type + blob) is accepted."""
    parts = _FIXTURE_ED25519_PUB.split()
    key_type, fp = public_key_metadata(f"{parts[0]} {parts[1]}")
    assert key_type == "ed25519"
    assert fp == _FIXTURE_ED25519_FP
