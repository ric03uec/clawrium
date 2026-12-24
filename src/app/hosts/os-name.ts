// The operating system as a person writes it, such as "Ubuntu 24.04".
export function osName(os?: string, version?: string) {
  if (!os) return "";
  return `${os[0].toUpperCase()}${os.slice(1)}${version ? ` ${version}` : ""}`;
}
