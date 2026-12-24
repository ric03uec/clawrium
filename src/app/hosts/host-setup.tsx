"use client";

// A saved host that is not set up: the script to run on the machine, and the
// page where the operator validates and initializes it.

import { CodeText } from "@/app/_components/design-system-pending/code-text";
import { CodeBlock } from "@/app/_components/design-system-pending/code-block";
import { BackLink } from "@/app/_components/design-system-pending/back-link";
import { useCallback, useEffect, useState } from "react";
import { Badge } from "@/design-system/badge";
import { Button } from "@/design-system/button";
import { Callout } from "@/design-system/callout";
import { Card } from "@/design-system/card";
import { ConfirmDialog } from "@/app/_components/design-system-pending/confirm-dialog";
import { PageHeader } from "@/design-system/page-header";
import { Terminal } from "@/design-system/terminal";
import { CardTitle } from "@/design-system/ui/card";
import { HostState } from "./host-state";
import { navigateHost } from "./host-location";
import { HostLogs, type HostOperation } from "./host-logs";

async function responseMessage(response: Response) {
  const body = await response.json().catch(() => ({}));
  return body.error || body.message || `Request failed (${response.status}).`;
}

// A port is present only when the person entered one: name:port or [IPv6]:port.
function sshTarget(address: string) {
  const match = /^(?:\[(.+)\]|([^:]+)):(\d+)$/.exec(address);
  return match ? `${match[1] ?? match[2]} (port ${match[3]})` : address;
}

export function HostScript({
  name,
  address,
  script,
  account,
}: {
  name: string;
  address: string;
  script: string;
  account: string;
}) {
  const [error, setError] = useState("");
  const file = `clawrium-setup-${name}.sh`;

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
        Sign in to {sshTarget(address)} yourself, with your own account that can
        use sudo, and run this script once. It creates the {account} account and
        lets Clawrium sign in to it with a key. Then come back and click
        Validate host.
      </p>
      <CodeBlock
        trackingId="hosts.terminal.setup"
        title={file}
        code={script + "\n"}
        onCopyError={() => setError("Could not copy the setup script.")}
        data-testid="host-setup-block"
      />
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
  account: string;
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
  const [validating, setValidating] = useState(false);
  // Clawrium cannot see the script run, so step 1 stays current until Validate.
  const current = verified ? 2 : validating ? 1 : 0;
  const url = `/api/hosts/${encodeURIComponent(host.name)}`;
  const [attempts, setAttempts] = useState<HostOperation[]>([]);
  const readAttempts = useCallback(async () => {
    const response = await fetch(`${url}/logs`, { credentials: "same-origin", cache: "no-store" });
    if (response.ok) setAttempts((await response.json()).operations || []);
  }, [url]);
  // Attempts also come from other clients, and one in progress adds lines.
  useEffect(() => {
    const load = () => void readAttempts().catch(() => {});
    load();
    const timer = window.setInterval(load, validating ? 1000 : 5000);
    return () => window.clearInterval(timer);
  }, [readAttempts, validating]);

  const post = (action: "validate" | "initialize") =>
    fetch(`${url}/${action}`, {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enrollment_id: host.enrollment_id }),
    });
  async function validate() {
    setValidating(true);
    setBusy(true);
    setNotice("");
    try {
      const response = await post("validate");
      if (!response.ok) {
        // The log says why; it is not repeated here.
        await readAttempts();
        setNotice(response.status >= 500 ? await responseMessage(response) : "Validation failed. The log below says why.");
        return;
      }
      await readAttempts();
      await onChange();
    } catch {
      setNotice("Could not validate the host.");
    } finally {
      setValidating(false);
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
    <div className="flex flex-col gap-6">
      <BackLink trackingId="hosts.link.all" href="/hosts/">
        All hosts
      </BackLink>
      <PageHeader
        trackingId="hosts.page-header.pending"
        eyebrow="Hosts"
        title={host.name}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <span className="min-w-0 break-all"><CodeText>{host.address}</CodeText></span>
            <HostState value={host.actual_state} />
          </span>
        }
      />
      {host.labels?.description && <p>{host.labels.description}</p>}
      <Card trackingId="hosts.card.setup" className="grid gap-4 p-4">
        <CardTitle>
          <h2>Set up this host</h2>
        </CardTitle>
        <ol className="grid list-decimal gap-1 pl-6">
          {[
            "Run the script on the host (you).",
            "Validate: Clawrium signs in and checks the machine.",
            "Initialize: Clawrium finishes the setup.",
          ].map((step, index) => (
            <li
              key={step}
              aria-current={index === current ? "step" : undefined}
            >
              {step}{" "}
              {index === current && (
                <Badge tone="signal" trackingId="hosts.badge.current-step">
                  Current step
                </Badge>
              )}
            </li>
          ))}
        </ol>
        <HostScript
          name={host.name}
          address={host.address}
          script={host.setup}
          account={host.account}
        />
        {verified ? (
          <Callout
            trackingId="hosts.callout.verified"
            tone="success"
            role="status"
            title="The machine is verified. Initialize it to finish setup."
          />
        ) : null}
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
      {attempts.length > 0 && <HostLogs operations={attempts} sandboxOperations={[]} opened={null} />}
      {confirming && (
        <ConfirmDialog
          title={`Delete ${host.name}?`}
          description="This removes the saved host and its key. A setup script that already ran leaves its account and public key on the machine."
          confirmLabel="Delete host"
          destructive
          pending={busy}
          onCancel={() => setConfirming(false)}
          onConfirm={() => void remove()}
        />
      )}
    </div>
  );
}
