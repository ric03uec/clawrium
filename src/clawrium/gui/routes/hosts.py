"""Host validation API routes.

POST /api/hosts/{host_id}/validate          — re-run openclaw sandbox health probe.
POST /api/hosts/{host_id}/validate/simulate — return a synthetic failure
     without contacting any SSH server or writing fleet state.

Both endpoints are POST to prevent CSRF via cross-origin GET; the
TrustedHostMiddleware + CORS origin allow-list already limits access to
localhost, but GET requests for state-mutating or resource-consuming
operations are an additional exposure vector.

Browser responses use fixed validation messages, not SSH diagnostics.
"""

from __future__ import annotations

import logging

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from clawrium.cli.clawctl.host.delete import remove_host_record
from clawrium.cli.clawctl.host.edit import HostnameConflictError, apply_hostname
from clawrium.cli.output._sanitize import sanitize
from clawrium.core.hosts import AddressError, HostsFileCorruptedError, get_host, update_host

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/hosts", tags=["hosts"])

_CORRUPT_CONFIG_MSG = "Fleet configuration is unavailable. Check server logs."
_VALIDATION_DETAILS = {
    "healthy": None,
    "unhealthy": "Sandbox did not pass the connectivity check.",
    "error": "Connectivity check failed to run.",
    "legacy": "This agent has no configured sandbox.",
}


def _lookup_host(host_id: str) -> dict:
    try:
        host = get_host(host_id)
    except HostsFileCorruptedError as exc:
        logger.error("hosts.json corrupted while looking up %r: %s", host_id, exc)
        raise HTTPException(status_code=503, detail=_CORRUPT_CONFIG_MSG) from exc
    if host is None:
        raise HTTPException(status_code=404, detail=f"host {host_id!r} not found")
    return host


@router.delete("/{host_id}")
def delete_host(host_id: str) -> dict:
    """Remove the local host record and managed keys, not remote state."""
    host = _lookup_host(host_id)
    try:
        removed = remove_host_record(host)
    except HostsFileCorruptedError as exc:
        logger.error("hosts.json corrupted while removing %r: %s", host_id, exc)
        raise HTTPException(status_code=503, detail=_CORRUPT_CONFIG_MSG) from exc
    except Exception as exc:
        logger.exception("Failed to remove host %r", host_id)
        raise HTTPException(status_code=500, detail="Failed to remove host") from exc
    if not removed:
        raise HTTPException(status_code=500, detail="Failed to remove host")
    return {"host": host_id, "removed": True}


class EditAddressRequest(BaseModel):
    hostname: str


@router.patch("/{host_id}/address")
def edit_address(host_id: str, request: EditAddressRequest) -> dict:
    """Change the primary address without changing the host's identity."""
    host = _lookup_host(host_id)
    try:
        updated = update_host(
            host["hostname"], lambda record: apply_hostname(record, request.hostname)
        )
    except AddressError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except HostnameConflictError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except HostsFileCorruptedError as exc:
        logger.error("hosts.json corrupted while editing %r: %s", host_id, exc)
        raise HTTPException(status_code=503, detail=_CORRUPT_CONFIG_MSG) from exc
    if not updated:
        raise HTTPException(status_code=404, detail=f"host {host_id!r} not found")
    return {"hostname": request.hostname.strip()}


def _public_validation_rows(rows: list[dict]) -> list[dict]:
    safe = []
    for r in rows:
        status = r.get("status")
        if not isinstance(status, str) or status not in _VALIDATION_DETAILS:
            status = "error"
        safe.append(
            {
                "agent": sanitize(str(r.get("agent", ""))),
                "sandbox": sanitize(str(r.get("sandbox", ""))),
                "status": status,
                "detail": _VALIDATION_DETAILS[status],
            }
        )
    return safe


@router.post("/{host_id}/validate")
async def validate_host(host_id: str) -> dict:
    """Re-run the openclaw sandbox health probe for *host_id*."""
    import asyncio

    host = _lookup_host(host_id)

    from clawrium.cli.clawctl.host.validate import _probe_openclaw_agents

    rows = await asyncio.to_thread(_probe_openclaw_agents, host)
    safe_rows = _public_validation_rows(rows)
    healthy = all(r["status"] == "healthy" for r in safe_rows)
    return {"host": host_id, "healthy": healthy, "agents": safe_rows}


@router.get("/{host_id}/validate", include_in_schema=False)
@router.get("/{host_id}/validate/simulate", include_in_schema=False)
def reject_validation_get(host_id: str) -> None:
    # Keep the SPA fallback from responding successfully to these POST-only actions.
    raise HTTPException(status_code=405, detail="Method not allowed", headers={"Allow": "POST"})


@router.post("/{host_id}/validate/simulate")
async def simulate_validate_failure(host_id: str) -> dict:
    """Return a synthetic validation failure without contacting any SSH server.

    Useful for testing the GUI's failure-handling UI path.  The host must
    exist in hosts.json (404 otherwise), but no SSH connection is opened and
    fleet state is never written.
    """
    _lookup_host(host_id)
    from clawrium.cli.clawctl.host.validate import _simulated_ssh_failure

    return {
        "host": host_id,
        "healthy": False,
        "simulated": True,
        "agents": _simulated_ssh_failure(),
    }
