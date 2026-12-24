// A provider's connection: the last test's result, and the button that runs one.
// The test itself runs on the server, which alone holds the credential.
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/design-system/button";
import { StatusChip } from "@/design-system/status-chip";

export type Check = { status: string; detail: string; checked_at: string };

const shown: Record<string, [string, string]> = {
  valid: ["Valid", "online"],
  refused: ["Refused", "error"],
  could_not_test: ["Could not test", "degraded"],
};
const words = (check?: Check) => shown[check?.status ?? ""] ?? ["Not tested", "unknown"];
export const connectionWord = (check?: Check) => words(check)[0];

export function ConnectionState({ check }: { check?: Check }) {
  const [word, tone] = words(check);
  return <StatusChip trackingId="providers.status.connection" status={tone} label={word} />;
}

// A page that has just saved a ChatGPT sign-in asks for one test on arrival,
// because nothing checked the file when it was saved.
const pending = "clawrium.provider-check";
export const testOnArrival = (name: string) => sessionStorage.setItem(pending, name);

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
  useEffect(() => {
    if (sessionStorage.getItem(pending) !== name) return;
    const timer = window.setTimeout(() => {
      sessionStorage.removeItem(pending);
      void test();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [name, test]);
  return { testing, error, test };
}

export function TestConnectionButton({ testing, onClick }: { testing: boolean; onClick: () => void }) {
  return (
    <Button trackingId="providers.detail.test" type="button" variant="outline" disabled={testing} onClick={onClick}>
      {testing ? "Testing…" : "Test connection"}
    </Button>
  );
}
