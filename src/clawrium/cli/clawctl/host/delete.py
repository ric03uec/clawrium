"""`clawctl host delete <hostname>` — remove a host record.

Non-interactive contract:
- `--yes` → proceed silently.
- TTY stdin + no `--yes` → confirm prompt; decline aborts exit 0.
- Non-TTY stdin + no `--yes` → fail fast (Error + Hint).
"""

from __future__ import annotations

import typer

from clawrium.cli.clawctl._common import confirm_destructive
from clawrium.cli.clawctl.host._shared import display_name, hostname_key, safe_get_host
from clawrium.cli.output import emit_error, stream_action
from clawrium.core.hosts import remove_host
from clawrium.core.keys import delete_host_keys


def remove_host_record(host: dict) -> bool:
    """Remove the local host record and its managed keys, never the remote host."""
    canonical = hostname_key(host)
    if not remove_host(canonical):
        return False
    delete_host_keys(host.get("key_id") or canonical)
    return True


def delete(
    hostname: str = typer.Argument(..., help="Host name or alias to delete."),
    yes: bool = typer.Option(False, "--yes", "-y", help="Skip confirm prompt."),
) -> None:
    """Delete a host record (and its keypair). Use --yes to skip prompt."""
    host = safe_get_host(hostname)
    name = display_name(host)
    confirm_destructive(
        prompt=f"Delete host '{name}'? This removes its local record.",
        yes=yes,
    )

    if not remove_host_record(host):
        emit_error(f"failed to remove host {name!r}")
    stream_action(resource=f"host/{name}", message="deleted")
