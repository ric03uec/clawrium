"use client";

import { useState } from "react";
import { api, type HostValidation } from "@/lib/api";
import { type TopologyHost } from "@/lib/types";
import { Modal } from "@/components/ui/modal";
import { OSIcon } from "@/components/ui/os-icon";
import { AgentLogo, Button, Input } from "@/design-system";
import { StatusDot } from "@/components/ui/status-dot";
import { safeDisplayText } from "@/lib/display-text";

interface HostDetailModalProps {
  host: TopologyHost | null;
  onClose: () => void;
  onAddressEdited?: (host: TopologyHost, hostname: string) => Promise<void>;
  onRemoved?: () => void;
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="pt-3 border-t border-default">
      <div className="text-xs font-medium text-muted mb-2">{title}</div>
      {children}
    </div>
  );
}

function InfoRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between py-0.5">
      <span className="text-xs text-muted">{label}</span>
      <div className="text-xs font-medium text-primary-text">{children}</div>
    </div>
  );
}

export function HostDetailModal({ host, onClose, onAddressEdited, onRemoved }: HostDetailModalProps) {
  if (!host) return null;
  return <HostDetailContent key={host.alias || host.hostname} host={host} onClose={onClose} onAddressEdited={onAddressEdited} onRemoved={onRemoved} />;
}

function HostDetailContent({ host, onClose, onAddressEdited, onRemoved }: { host: TopologyHost; onClose: () => void; onAddressEdited?: HostDetailModalProps["onAddressEdited"]; onRemoved?: () => void }) {
  const hostId = host.alias || host.hostname;
  const hostName = safeDisplayText(hostId);
  const [pending, setPending] = useState(false);
  const [editing, setEditing] = useState(false);
  const [address, setAddress] = useState(safeDisplayText(host.hostname));
  const [editError, setEditError] = useState<string | null>(null);
  const [removeError, setRemoveError] = useState<string | null>(null);

  async function removeHost() {
    if (!window.confirm(`Remove host '${hostName}'? This removes its local record and managed keys, not remote state.`)) return;
    setPending(true);
    setRemoveError(null);
    try {
      await api.removeHost(hostId);
      onRemoved?.();
    } catch (error) {
      setRemoveError(error instanceof Error ? safeDisplayText(error.message) : "Request failed");
    } finally {
      setPending(false);
    }
  }

  async function saveAddress(event: React.FormEvent) {
    event.preventDefault();
    setPending(true);
    setEditError(null);
    try {
      const updated = await api.editHostAddress(hostId, address);
      await onAddressEdited?.(host, updated.hostname);
      setEditing(false);
    } catch (error) {
      setEditError(error instanceof Error ? safeDisplayText(error.message) : "Request failed");
    } finally {
      setPending(false);
    }
  }
  const [result, setResult] = useState<{ simulation: boolean; data?: HostValidation; error?: string } | null>(null);

  async function validate(simulation: boolean) {
    setPending(true);
    setResult(null);
    try {
      const data = await (simulation ? api.simulateHostValidation(hostId) : api.validateHost(hostId));
      setResult({ simulation, data });
    } catch (error) {
      setResult({ simulation, error: error instanceof Error ? safeDisplayText(error.message) : "Request failed" });
    } finally {
      setPending(false);
    }
  }

  return (
    <Modal
      open={!!host}
      onClose={onClose}
      title={hostName}
      footer={
        <Button trackingId="hosts.host-modal.close" variant="ghost" size="sm" onClick={onClose}>
          Close
        </Button>
      }
    >
      <div className="space-y-0">
        {/* Machine */}
        <div className="pb-3">
          <div className="text-xs font-medium text-muted mb-2">Machine</div>
          {host.labels && Object.keys(host.labels).length > 0 &&
            Object.entries(host.labels).map(([k, v]) => (
              <InfoRow key={k} label={safeDisplayText(k)}>{safeDisplayText(v)}</InfoRow>
            ))
          }
          <InfoRow label="Hostname">
            <span className="font-mono">{safeDisplayText(host.hostname)}</span>
          </InfoRow>
          {host.os_family && (
            <InfoRow label="OS">
              <OSIcon os={host.os_family} variant="chip" size={12} />
            </InfoRow>
          )}
          {host.hardware?.architecture && (
            <InfoRow label="Architecture">{safeDisplayText(host.hardware.architecture)}</InfoRow>
          )}
          {host.hardware?.cores != null && (
            <InfoRow label="CPU">{host.hardware.cores} cores</InfoRow>
          )}
          {host.hardware?.memtotal_mb != null && (
            <InfoRow label="Memory">
              {host.hardware.memtotal_mb >= 1024
                ? `${Math.round(host.hardware.memtotal_mb / 1024)} GB`
                : `${host.hardware.memtotal_mb} MB`}
            </InfoRow>
          )}
        </div>

        {/* Connectivity */}
        <Section title="Connectivity">
          {host.addresses.length === 0 ? (
            <span className="text-xs text-muted">No addresses configured</span>
          ) : (
            <div className="space-y-0.5">
              {host.addresses.map((addr, i) => (
                <div key={i} className="flex items-center justify-between py-0.5">
                  <span className="text-xs text-muted">
                    {safeDisplayText(addr.label ?? (addr.is_primary ? "primary" : "address"))}
                  </span>
                  <span className="text-xs font-mono font-medium text-primary-text">
                    {safeDisplayText(addr.address)}
                  </span>
                </div>
              ))}
            </div>
          )}
          {editing ? (
            <form onSubmit={saveAddress} className="mt-2 space-y-2">
              <label className="text-xs text-muted" htmlFor="host-edit-address">New address</label>
              <Input trackingId="hosts.host-modal.address" id="host-edit-address" value={address} onChange={(event) => setAddress(event.target.value)} disabled={pending} />
              <div className="flex gap-2">
                <Button trackingId="hosts.host-modal.save-address" size="sm" disabled={pending} type="submit">Save address</Button>
                <Button trackingId="hosts.host-modal.cancel-address" size="sm" variant="ghost" disabled={pending} type="button" onClick={() => { setEditing(false); setEditError(null); }}>Cancel</Button>
              </div>
              {editError && <div role="alert" className="text-xs">Edit address failed: {editError}</div>}
            </form>
          ) : (
            <Button trackingId="hosts.host-modal.edit-address" size="sm" disabled={pending} onClick={() => { setAddress(safeDisplayText(host.hostname)); setEditing(true); }}>Edit address</Button>
          )}
          <div className="flex gap-2 mt-2">
            <Button trackingId="hosts.host-modal.validate" size="sm" disabled={pending} onClick={() => validate(false)}>Re-verify connectivity</Button>
            <Button trackingId="hosts.host-modal.simulate" variant="ghost" size="sm" disabled={pending} onClick={() => validate(true)}>Simulate SSH failure</Button>
          </div>
          {result && (
            <div role="status" className="text-xs mt-2">
              <div>{result.simulation ? "Simulation (not real host health)" : "Connectivity verification"}: {result.error ? `Request failed: ${result.error}` : result.data?.agents.length === 0 ? "No OpenClaw sandboxes to verify" : result.data?.healthy ? "Healthy" : "Failed"}</div>
              {result.data?.agents.map((agent, index) => (
                 <div key={`${agent.agent}-${index}`}>{safeDisplayText(agent.agent)}: {safeDisplayText(agent.status)}{agent.detail ? ` — ${safeDisplayText(agent.detail)}` : ""}</div>
              ))}
            </div>
          )}
        </Section>

        {/* SSH Identity */}
        <Section title="SSH Identity">
          <InfoRow label="User">{safeDisplayText(host.user)}</InfoRow>
          <InfoRow label="SSH Key">
            {host.has_key ? "Configured" : "Not configured"}
          </InfoRow>
          {host.ssh_key_type && (
            <InfoRow label="Key Type">
              <span className="font-mono">{safeDisplayText(host.ssh_key_type)}</span>
            </InfoRow>
          )}
          {host.ssh_key_fingerprint && (
            <InfoRow label="Fingerprint">
              <span className="font-mono text-[10px]">{safeDisplayText(host.ssh_key_fingerprint)}</span>
            </InfoRow>
          )}
        </Section>

        {/* Agents */}
        <Section title={`Agents (${host.agent_count})`}>
          {host.agents.length === 0 ? (
            <span className="text-xs text-muted">No agents installed</span>
          ) : (
            <div className="space-y-2">
              {host.agents.map((agent) => (
                <div key={agent.agent_key} className="flex items-center gap-2">
                  <StatusDot status={agent.status} size="sm" />
                  <AgentLogo
                    trackingId="hosts.host-modal.agent-logo"
                    kind={agent.agent_type}
                    size={14}
                  />
                  <span className="text-xs text-primary-text">{safeDisplayText(agent.agent_name)}</span>
                  <span className="text-[10px] text-muted ml-auto">{safeDisplayText(agent.agent_type)}</span>
                </div>
              ))}
            </div>
          )}
        </Section>
        <div className="pt-3">
          <Button trackingId="hosts.host-modal.remove" variant="danger" size="sm" disabled={pending} onClick={removeHost}>Remove host</Button>
          {removeError && <div role="alert" className="text-xs mt-2">Remove host failed: {removeError}</div>}
        </div>
      </div>
    </Modal>
  );
}
