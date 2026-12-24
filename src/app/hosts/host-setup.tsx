"use client";

// A saved host that is not set up: the script to run on the machine, and the
// page where the operator validates and initializes it.

import { useState } from "react";
import { Button } from "@/design-system/button";
import { Card } from "@/design-system/card";
import { ConfirmDialog } from "@/design-system/confirm-dialog";
import { PageHeader } from "@/design-system/page-header";
import { Terminal } from "@/design-system/terminal";
import { HostState } from "./host-state";
import { navigateHost } from "./host-location";

async function responseMessage(response: Response) {
  const body = await response.json().catch(() => ({}));
  return body.error || body.message || `Request failed (${response.status}).`;
}

// Stored addresses are always host:port.
function sshTarget(address: string) {
  const [host, port] = address.split(":");
  return port === "22" || !port ? host : `${host} (port ${port})`;
}

export function HostScript({
  name,
  address,
  script,
}: {
  name: string;
  address: string;
  script: string;
}) {
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState("");
  const file = `clawrium-setup-${name}.sh`;

  async function copy() {
    try {
      await navigator.clipboard.writeText(script + "\n");
      setError("");
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setError("Could not copy the setup script.");
    }
  }
  function download() {
    const url = URL.createObjectURL(
      new Blob([script + "\n"], { type: "text/x-shellscript" }),
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = file;
    link.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="grid min-w-0 gap-3">
      <p>
        SSH into {sshTarget(address)} as any sudo-capable user, then paste this
        block:
      </p>
      <Button
        trackingId="hosts.button.copy-setup"
        type="button"
        variant="outline"
        size="sm"
        className="justify-self-end"
        onClick={() => void copy()}
      >
        {copied ? "Copied" : "Copy"}
      </Button>
      <div className="max-h-64 min-w-0 overflow-auto">
        <Terminal
          trackingId="hosts.terminal.setup"
          chrome
          title={file}
          lines={script
            .split("\n")
            .map((line) => ({ text: line || " ", dim: line.startsWith("#") }))}
          data-testid="host-setup-block"
        />
      </div>
      <p>
        Or download it as a file, copy it to the machine and run this from the
        folder that holds it:
      </p>
      <Terminal
        trackingId="hosts.terminal.setup-command"
        lines={[{ text: `bash ${file}`, prompt: true }]}
      />
      <Button
        trackingId="hosts.button.download-setup"
        type="button"
        variant="outline"
        size="sm"
        className="justify-self-start"
        onClick={download}
      >
        Download script
      </Button>
      {error && <p role="alert">{error}</p>}
    </div>
  );
}

export type PendingHost = {
  name: string;
  address: string;
  actual_state: string;
  enrollment_id: string;
  setup: string;
  labels?: Record<string, string>;
};

export function PendingHostPage({
  host,
  onChange,
}: {
  host: PendingHost;
  onChange: () => Promise<void>;
}) {
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const verified = host.actual_state === "verified";
  const url = `/api/hosts/${encodeURIComponent(host.name)}`;

  const post = (action: "validate" | "initialize") =>
    fetch(`${url}/${action}`, {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enrollment_id: host.enrollment_id }),
    });
  async function validate() {
    setBusy(true);
    setNotice("");
    try {
      const response = await post("validate");
      if (!response.ok) {
        setNotice(await responseMessage(response));
        return;
      }
      await onChange();
      setNotice("Host verified. Initialize it to finish setup.");
    } catch {
      setNotice("Could not validate the host.");
    } finally {
      setBusy(false);
    }
  }
  async function initialize() {
    setBusy(true);
    setNotice("");
    try {
      const response = await post("initialize");
      if (!response.ok) {
        setNotice(await responseMessage(response));
        return;
      }
      const id = (await response.json()).operation?.id;
      if (typeof id !== "string" || !id)
        throw Error("Missing initialization operation");
      await onChange();
      navigateHost(
        `/hosts/${encodeURIComponent(host.name)}/overview/?operation=${encodeURIComponent(id)}`,
      );
    } catch {
      setNotice("Could not start initialization.");
    } finally {
      setBusy(false);
    }
  }
  async function remove() {
    setBusy(true);
    try {
      const response = await fetch(url, {
        method: "DELETE",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sandboxes: [] }),
      });
      if (!response.ok) {
        setNotice(await responseMessage(response));
        return;
      }
      window.sessionStorage.setItem("clawrium.host-deleted", host.name);
      navigateHost("/hosts/");
    } catch {
      setNotice("Could not delete the host.");
    } finally {
      setBusy(false);
      setConfirming(false);
    }
  }

  return (
    <div className="space-y-6">
      <a className="ds-link" href="/hosts/">
        All hosts
      </a>
      <PageHeader
        trackingId="hosts.page-header.pending"
        eyebrow="Hosts"
        title={host.name}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <code className="app-code">{host.address}</code>
            <HostState value={host.actual_state} />
          </span>
        }
      />
      {host.labels?.description && <p>{host.labels.description}</p>}
      <Card trackingId="hosts.card.setup" className="grid gap-4 p-4">
        <h2>Set up this host</h2>
        <HostScript
          name={host.name}
          address={host.address}
          script={host.setup}
        />
        <p>
          {verified
            ? "The machine is verified."
            : "When the script has finished, validate the host."}
        </p>
        {notice && <p role="status">{notice}</p>}
        <div className="flex flex-wrap justify-end gap-2">
          <Button
            trackingId="hosts.button.delete-pending"
            type="button"
            variant="outline"
            onClick={() => setConfirming(true)}
            disabled={busy}
          >
            Delete host
          </Button>
          {verified ? (
            <Button
              key="initialize"
              trackingId="hosts.button.initialize"
              type="button"
              onClick={() => void initialize()}
              disabled={busy}
            >
              Initialize host
            </Button>
          ) : (
            <Button
              key="validate"
              trackingId="hosts.button.validate"
              type="button"
              onClick={() => void validate()}
              disabled={busy}
            >
              Validate host
            </Button>
          )}
        </div>
      </Card>
      {confirming && (
        <ConfirmDialog
          open
          onOpenChange={setConfirming}
          trackingId="hosts.confirm-dialog.delete-pending"
          title={`Delete ${host.name}?`}
          description="This removes the saved host and its key. A setup script that already ran leaves its account and public key on the machine."
          confirmLabel="Delete host"
          tone="destructive"
          pending={busy}
          onConfirm={() => void remove()}
        />
      )}
    </div>
  );
}
