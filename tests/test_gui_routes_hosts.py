"""Tests for /api/hosts/{host_id}/validate and /simulate endpoints."""

from __future__ import annotations

import json
from pathlib import Path
from unittest.mock import patch

import pytest
from fastapi.testclient import TestClient

from clawrium.core.hosts import HostsFileCorruptedError
from clawrium.gui.server import app


def _seed_hosts(config_dir: Path, with_openclaw: bool = False) -> None:
    agents: dict = {}
    if with_openclaw:
        agents["oc1"] = {
            "type": "openclaw",
            "agent_name": "oc1",
            "name": "oc1",
            "config": {"sandbox_name": "my-sandbox"},
        }
    hosts = [
        {
            "hostname": "192.168.1.50",
            "alias": "testbox",
            "port": 22,
            "user": "xclm",
            "agents": agents,
        }
    ]
    config_dir.mkdir(parents=True, exist_ok=True)
    (config_dir / "hosts.json").write_text(json.dumps(hosts))


def test_edit_address_preserves_host_identity_and_other_addresses(isolated_config: Path):
    _seed_hosts(isolated_config)
    path = isolated_config / "hosts.json"
    hosts = json.loads(path.read_text())
    hosts[0].update({
        "key_id": "stable-key",
        "labels": {"zone": "lab"},
        "addresses": [
            {"address": "192.168.1.50", "is_primary": True, "label": "lan"},
            {"address": "host.example", "is_primary": False, "label": "dns"},
        ],
    })
    path.write_text(json.dumps(hosts))
    with TestClient(app, base_url="http://localhost:36000") as client:
        response = client.patch(
            "/api/hosts/testbox/address", json={"hostname": " 192.168.1.51 "}
        )
    assert response.status_code == 200
    updated = json.loads(path.read_text())[0]
    assert updated["hostname"] == "192.168.1.51"
    assert updated["key_id"] == "stable-key"
    assert updated["alias"] == "testbox"
    assert updated["labels"] == {"zone": "lab"}
    assert updated["addresses"][0] == {
        "address": "192.168.1.51", "is_primary": True, "label": "lan"
    }
    assert updated["addresses"][1] == hosts[0]["addresses"][1]


@pytest.mark.parametrize(
    ("hostname", "status"),
    [("", 400), ("host;touch /tmp/nope", 400), ("192.168.1.99", 409)],
)
def test_edit_address_rejection_does_not_write(isolated_config: Path, hostname: str, status: int):
    _seed_hosts(isolated_config)
    path = isolated_config / "hosts.json"
    hosts = json.loads(path.read_text())
    hosts.append({"hostname": "192.168.1.99", "alias": "other", "agents": {}})
    path.write_text(json.dumps(hosts))
    before = path.read_bytes()
    with TestClient(app, base_url="http://localhost:36000") as client:
        response = client.patch("/api/hosts/testbox/address", json={"hostname": hostname})
    assert response.status_code == status
    assert response.json()["detail"]
    assert path.read_bytes() == before


@pytest.mark.parametrize("key_id", [None, "stable-key"])
def test_remove_host_dispatches_local_removal(isolated_config: Path, key_id: str | None):
    _seed_hosts(isolated_config)
    path = isolated_config / "hosts.json"
    records = json.loads(path.read_text())
    records[0]["key_id"] = key_id
    path.write_text(json.dumps(records))
    with (
        patch("clawrium.cli.clawctl.host.delete.remove_host", return_value=True) as remove,
        patch("clawrium.cli.clawctl.host.delete.delete_host_keys") as keys,
        TestClient(app, base_url="http://localhost:36000") as client,
    ):
        response = client.delete("/api/hosts/testbox")
    assert response.status_code == 200
    assert response.json()["removed"] is True
    remove.assert_called_once_with("192.168.1.50")
    keys.assert_called_once_with(key_id or "192.168.1.50")
    assert json.loads(path.read_text()) == records


def test_remove_unknown_host_does_not_dispatch(isolated_config: Path):
    _seed_hosts(isolated_config)
    with (
        patch("clawrium.cli.clawctl.host.delete.remove_host") as remove,
        patch("clawrium.cli.clawctl.host.delete.delete_host_keys") as keys,
        TestClient(app, base_url="http://localhost:36000") as client,
    ):
        response = client.delete("/api/hosts/missing")
    assert response.status_code == 404
    remove.assert_not_called()
    keys.assert_not_called()


@pytest.mark.parametrize("failure", [False, OSError("secret path")])
def test_remove_host_failure_is_reported(isolated_config: Path, failure):
    _seed_hosts(isolated_config)
    kwargs = {"side_effect": failure} if isinstance(failure, Exception) else {"return_value": failure}
    with (
        patch("clawrium.cli.clawctl.host.delete.remove_host", **kwargs),
        patch("clawrium.cli.clawctl.host.delete.delete_host_keys") as keys,
        TestClient(app, base_url="http://localhost:36000") as client,
    ):
        response = client.delete("/api/hosts/testbox")
    assert response.status_code == 500
    assert "secret path" not in response.text
    keys.assert_not_called()


def test_remove_host_key_failure_is_reported(isolated_config: Path):
    _seed_hosts(isolated_config)
    with (
        patch("clawrium.cli.clawctl.host.delete.remove_host", return_value=True),
        patch("clawrium.cli.clawctl.host.delete.delete_host_keys", side_effect=OSError("secret path")),
        TestClient(app, base_url="http://localhost:36000") as client,
    ):
        response = client.delete("/api/hosts/testbox")
    assert response.status_code == 500
    assert "secret path" not in response.text


# ---------------------------------------------------------------------------
# 404 paths
# ---------------------------------------------------------------------------


def test_validate_404_unknown_host(isolated_config: Path):
    _seed_hosts(isolated_config)
    with TestClient(app, base_url="http://localhost:36000") as client:
        resp = client.post("/api/hosts/no-such-host/validate")
    assert resp.status_code == 404


def test_simulate_404_unknown_host(isolated_config: Path):
    _seed_hosts(isolated_config)
    with TestClient(app, base_url="http://localhost:36000") as client:
        resp = client.post("/api/hosts/no-such-host/validate/simulate")
    assert resp.status_code == 404


# ---------------------------------------------------------------------------
# 503 when hosts.json is corrupted — B1 fix coverage (W1)
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "url",
    ["/api/hosts/testbox/validate", "/api/hosts/testbox/validate/simulate"],
)
def test_corrupted_config_returns_503_without_path(isolated_config: Path, url: str):
    """HostsFileCorruptedError must yield 503 with a sanitized message."""
    _seed_hosts(isolated_config)
    with patch(
        "clawrium.gui.routes.hosts.get_host",
        side_effect=HostsFileCorruptedError("path/to/hosts.json is broken"),
    ):
        with TestClient(app, base_url="http://localhost:36000") as client:
            resp = client.post(url)

    assert resp.status_code == 503
    body = resp.json()
    # Must NOT leak the raw path from HostsFileCorruptedError
    assert "hosts.json" not in body.get("detail", "")
    assert "path/to" not in body.get("detail", "")


# ---------------------------------------------------------------------------
# Real validation dispatches through _probe_openclaw_agents
# ---------------------------------------------------------------------------


def test_validate_dispatches_probe(isolated_config: Path):
    """POST /validate calls _probe_openclaw_agents with the full host record."""
    _seed_hosts(isolated_config, with_openclaw=True)

    fake_rows = [
        {"agent": "oc1", "sandbox": "my-sandbox", "status": "healthy", "detail": None}
    ]

    with patch(
        "clawrium.cli.clawctl.host.validate._probe_openclaw_agents",
        return_value=fake_rows,
    ) as mock_probe:
        with TestClient(app, base_url="http://localhost:36000") as client:
            resp = client.post("/api/hosts/testbox/validate")

    assert resp.status_code == 200
    body = resp.json()
    assert body["healthy"] is True
    assert body["host"] == "testbox"
    assert len(body["agents"]) == 1

    agent_row = body["agents"][0]
    assert agent_row["agent"] == "oc1"
    assert agent_row["sandbox"] == "my-sandbox"
    assert agent_row["status"] == "healthy"
    assert agent_row["detail"] is None

    mock_probe.assert_called_once()
    called_host = mock_probe.call_args[0][0]
    assert called_host["hostname"] == "192.168.1.50"
    assert called_host["alias"] == "testbox"


def test_validate_unhealthy_when_probe_reports_unhealthy(isolated_config: Path):
    _seed_hosts(isolated_config, with_openclaw=True)

    fake_rows = [
        {
            "agent": "oc1",
            "sandbox": "my-sandbox",
            "status": "unhealthy",
            "detail": "sandbox unreachable",
        }
    ]

    with patch(
        "clawrium.cli.clawctl.host.validate._probe_openclaw_agents",
        return_value=fake_rows,
    ):
        with TestClient(app, base_url="http://localhost:36000") as client:
            resp = client.post("/api/hosts/testbox/validate")

    assert resp.status_code == 200
    body = resp.json()
    assert body["healthy"] is False
    assert body["agents"][0]["detail"] == "Sandbox did not pass the connectivity check."


def test_validate_omits_internal_probe_diagnostics(isolated_config: Path):
    _seed_hosts(isolated_config, with_openclaw=True)
    diagnostic = "probe failed while reading /tmp/internal-probe.key"

    fake_rows = [
        {"agent": "oc1", "sandbox": "s", "status": "error", "detail": diagnostic}
    ]

    with patch(
        "clawrium.cli.clawctl.host.validate._probe_openclaw_agents",
        return_value=fake_rows,
    ):
        with TestClient(app, base_url="http://localhost:36000") as client:
            resp = client.post("/api/hosts/testbox/validate")

    assert resp.json()["agents"][0]["detail"] == "Connectivity check failed to run."
    assert "internal-probe.key" not in resp.text


# ---------------------------------------------------------------------------
# Simulate: no SSH, no fleet state writes
# ---------------------------------------------------------------------------


def test_simulate_returns_synthetic_failure(isolated_config: Path):
    _seed_hosts(isolated_config)

    with (
        patch(
            "clawrium.cli.clawctl.host.validate._probe_openclaw_agents"
        ) as mock_probe,
        patch("clawrium.core.hosts.save_hosts") as mock_save,
    ):
        with TestClient(app, base_url="http://localhost:36000") as client:
            resp = client.post("/api/hosts/testbox/validate/simulate")

    assert resp.status_code == 200
    body = resp.json()
    assert body["healthy"] is False
    assert body["simulated"] is True
    assert body["agents"][0]["status"] == "unhealthy"
    # Must not have opened an SSH connection or written fleet state
    mock_probe.assert_not_called()
    mock_save.assert_not_called()


@pytest.mark.parametrize("suffix", ["validate", "validate/simulate"])
def test_validation_routes_reject_get(isolated_config: Path, suffix: str):
    _seed_hosts(isolated_config)
    with (
        patch("clawrium.cli.clawctl.host.validate._probe_openclaw_agents") as probe,
        TestClient(app, base_url="http://localhost:36000") as client,
    ):
        response = client.get(f"/api/hosts/testbox/{suffix}")
    assert response.status_code == 405
    assert response.headers["allow"] == "POST"
    probe.assert_not_called()


def test_validate_dispatches_lifecycle_playbook(isolated_config: Path):
    _seed_hosts(isolated_config, with_openclaw=True)
    with patch(
        "clawrium.core.lifecycle._run_lifecycle_playbook", return_value=(True, None)
    ) as probe:
        with TestClient(app, base_url="http://localhost:36000") as client:
            response = client.post("/api/hosts/testbox/validate")
    assert response.json()["healthy"] is True
    assert probe.call_args.kwargs["operation"] == "nemoclaw_status"
    assert probe.call_args.kwargs["hostname"] == "192.168.1.50"


def test_simulate_is_deterministic_and_does_not_change_hosts(isolated_config: Path):
    _seed_hosts(isolated_config, with_openclaw=True)
    path = isolated_config / "hosts.json"
    before = path.read_bytes()
    with patch(
        "clawrium.core.lifecycle._run_lifecycle_playbook",
        side_effect=AssertionError("SSH called"),
    ):
        with TestClient(app, base_url="http://localhost:36000") as client:
            first = client.post("/api/hosts/testbox/validate/simulate")
            second = client.post("/api/hosts/testbox/validate/simulate")
    from clawrium.cli.clawctl.host.validate import _simulated_ssh_failure

    assert first.json() == second.json()
    assert first.json()["agents"] == _simulated_ssh_failure()
    assert path.read_bytes() == before
