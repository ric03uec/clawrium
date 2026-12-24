// A provider's connection: the last test's result, and the button that runs one.
// The test itself runs on the server, which alone holds the credential.
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/design-system/button";
import { StatusChip } from "@/design-system/status-chip";

export type Check = { status: string; detail: string; checked_at: string };

const shown: Record<string, [string, string]> = {
  valid: ["valid", "online"],
  refused: ["refused", "error"],
  could_not_test: ["could not test", "degraded"],
};
const words = (check?: Check) => shown[check?.status ?? ""] ?? ["not tested", "unknown"];
export const connectionWord = (check?: Check) => words(check)[0];

export function ConnectionState({ check }: { check?: Check }) {
  const [word, tone] = words(check);
  return <StatusChip trackingId="providers.status.connection" status={tone} label={word} />;
}

export function useConnectionTest<P>(name: string, onTested: (provider: P) => void) {
  const [testing, setTesting] = useState(false);
  const [error, setError] = useState("");
  const tested = useRef(onTested);
  useEffect(() => {
    tested.current = onTested;
  });
  const test = useCallback(async () => {
    setTesting(true);
    setError("");
    try {
      const response = await fetch(`/api/providers/${encodeURIComponent(name)}/check`, {
        method: "POST",
        credentials: "same-origin",
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw Error(body.error || `Request failed (${response.status}).`);
      tested.current(body.provider);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The connection test could not run.");
    } finally {
      setTesting(false);
    }
  }, [name]);
  return { testing, error, test };
}

export function TestConnectionButton({ testing, onClick }: { testing: boolean; onClick: () => void }) {
  return (
    <Button trackingId="providers.detail.test" type="button" variant="outline" disabled={testing} onClick={onClick}>
      {testing ? "Testing…" : "Test connection"}
    </Button>
  );
}
