// A fingerprint or machine identity, shortened in the middle to fit one line.
// The tooltip carries the whole value.
import { CodeText } from "./code-text";

export function Fingerprint({ value, missing = "not recorded" }: { value?: string; missing?: string }) {
  if (!value) return <CodeText>{missing}</CodeText>;
  const short = value.length > 24 ? `${value.slice(0, 14)}…${value.slice(-6)}` : value;
  return (
    <span title={value} className="whitespace-nowrap">
      <CodeText>{short}</CodeText>
    </span>
  );
}
