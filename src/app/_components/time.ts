// One way to write a time and a duration, on every screen.

export function formatTime(value?: string, missing = "never") {
  if (!value) return missing;
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? value
    : date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

export function formatDuration(milliseconds: number) {
  if (milliseconds < 1000) return `${Math.max(0, Math.round(milliseconds))} ms`;
  const seconds = Math.round(milliseconds / 1000);
  if (seconds < 60) return `${seconds} s`;
  return `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
}

export const formatDate = (value?: string, missing = "Not recorded") =>
  value ? new Date(value).toLocaleDateString(undefined, { dateStyle: "medium" }) : missing;

// How long ago, in one unit: 45s, 10m, 5h, 3d.
export function formatAge(value?: string, missing = "Not recorded") {
  if (!value) return missing;
  const seconds = Math.max(0, Math.floor((Date.now() - Date.parse(value)) / 1000));
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h`;
  return `${Math.floor(seconds / 86400)}d`;
}
