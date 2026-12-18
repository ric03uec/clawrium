"""Tests for shared system-level agent SSH identity provisioning."""

from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace

import pytest


def _host() -> dict:
    return {
        "hostname": "host.example",
        "key_id": "stable-host-id",
        "user": "xclm",
        "os_family": "linux",
    }


def test_preflight_precedes_generation_and_provision(
    monkeypatch, isolated_config, tmp_path
):
    from clawrium.core.agent_ssh_keys import ensure_agent_ssh_identity
    from clawrium.core.keys import generate_host_keypair

    generate_host_keypair("stable-host-id")
    calls: list[dict] = []

    def runner(**kwargs):
        calls.append(kwargs)
        return SimpleNamespace(status="successful")

    monkeypatch.setattr("clawrium.core.agent_ssh_keys.ansible_runner.run", runner)
    private, public = ensure_agent_ssh_identity(
        _host(), "agent-one", private_data_dir=tmp_path
    )

    assert private.exists() and public.exists()
    assert [call["extravars"]["agent_ssh_key_phase"] for call in calls] == [
        "preflight",
        "provision",
    ]
    assert calls[0]["extravars"]["controller_pair_exists"] is False
    assert calls[1]["extravars"]["controller_pair_exists"] is True
    assert "OPENSSH PRIVATE KEY" not in str(calls[1]["extravars"])


def test_provision_failure_keeps_controller_identity_for_safe_retry(
    monkeypatch, isolated_config, tmp_path
):
    from clawrium.core.agent_ssh_keys import (
        AgentSSHIdentityError,
        ensure_agent_ssh_identity,
    )
    from clawrium.core.keys import generate_host_keypair

    generate_host_keypair("stable-host-id")
    statuses = iter(["successful", "failed"])
    monkeypatch.setattr(
        "clawrium.core.agent_ssh_keys.ansible_runner.run",
        lambda **_kwargs: SimpleNamespace(status=next(statuses)),
    )
    try:
        ensure_agent_ssh_identity(_host(), "agent-one", private_data_dir=tmp_path)
    except AgentSSHIdentityError:
        pass
    else:
        raise AssertionError("provision failure must be reported")

    from clawrium.core.keys import read_agent_public_key

    fingerprint = read_agent_public_key("stable-host-id", "agent-one")
    assert fingerprint
    monkeypatch.setattr(
        "clawrium.core.agent_ssh_keys.ansible_runner.run",
        lambda **_kwargs: SimpleNamespace(status="successful"),
    )
    ensure_agent_ssh_identity(_host(), "agent-one", private_data_dir=tmp_path)
    assert read_agent_public_key("stable-host-id", "agent-one") == fingerprint


def test_preflight_failure_never_generates_controller_key(
    monkeypatch, isolated_config, tmp_path
):
    from clawrium.core.agent_ssh_keys import (
        AgentSSHIdentityError,
        ensure_agent_ssh_identity,
    )
    from clawrium.core.keys import generate_host_keypair, get_agent_private_key

    generate_host_keypair("stable-host-id")
    monkeypatch.setattr(
        "clawrium.core.agent_ssh_keys.ansible_runner.run",
        lambda **_kwargs: SimpleNamespace(status="failed"),
    )

    try:
        ensure_agent_ssh_identity(_host(), "agent-one", private_data_dir=tmp_path)
    except AgentSSHIdentityError:
        pass
    else:
        raise AssertionError("unsafe remote state must fail")
    assert get_agent_private_key("stable-host-id", "agent-one") is None


@pytest.mark.parametrize(
    "playbook", ["agent_ssh_keys.yaml", "agent_ssh_keys_macos.yaml"]
)
@pytest.mark.parametrize(
    "layout,controller_pair_exists,should_fail",
    [
        ("missing", False, False),  # first sync: no remote identity yet
        ("missing", True, False),
        ("file", False, True),  # orphaned remote identity
        ("file", True, False),
        ("symlink", True, True),  # symlinked identity always refused
    ],
)
def test_preflight_refusal_condition_under_real_ansible(
    tmp_path, playbook, layout, controller_pair_exists, should_fail
):
    """The refusal `when:` must evaluate (not error) for missing key files.

    ansible-core 2.20 raises on `selectattr('stat.islnk')` when a stat result
    has no `islnk` key, which is the case for a path that does not exist.
    """
    import shutil
    import subprocess
    import sys

    import yaml

    import clawrium.platform

    source = Path(clawrium.platform.__file__).parent / "playbooks" / playbook
    tasks = yaml.safe_load(source.read_text())[0]["tasks"]
    (task,) = [
        t for t in tasks if "occupied, incomplete" in str(t.get("ansible.builtin.fail"))
    ]
    ansible = Path(sys.executable).parent / "ansible-playbook"
    if not ansible.exists():
        ansible = shutil.which("ansible-playbook")
    if not ansible:
        pytest.skip("ansible-playbook is not installed")

    paths = [tmp_path / "id_ed25519", tmp_path / "id_ed25519.pub"]
    if layout == "file":
        for path in paths:
            path.write_text("key")
    elif layout == "symlink":
        target = tmp_path / "elsewhere"
        target.write_text("key")
        for path in paths:
            path.symlink_to(target)
    probe = [
        {
            "hosts": "localhost",
            "gather_facts": False,
            "vars": {"controller_pair_exists": controller_pair_exists},
            "tasks": [
                {
                    "ansible.builtin.stat": {"path": "{{ item }}", "follow": False},
                    "loop": [str(p) for p in paths],
                    "register": "agent_ssh_key_stats",
                },
                {"ansible.builtin.fail": {"msg": "REFUSED"}, "when": task["when"]},
            ],
        }
    ]
    probe_file = tmp_path / "probe.yaml"
    probe_file.write_text(yaml.safe_dump(probe))
    result = subprocess.run(
        [str(ansible), "-i", "localhost,", "-c", "local", str(probe_file)],
        capture_output=True,
        text=True,
        timeout=120,
    )
    output = result.stdout + result.stderr
    assert "has no attribute" not in output
    if should_fail:
        assert result.returncode != 0 and "REFUSED" in output
    else:
        assert result.returncode == 0, output
