// Host detail addresses share the exported /hosts document. Moving within it
// keeps the accepted HTTP response available while the operator follows it.
export function navigateHost(path: string) {
  window.history.pushState(null, "", path);
  window.dispatchEvent(new PopStateEvent("popstate"));
}

export function subscribeLocation(listener: () => void) {
  window.addEventListener("popstate", listener);
  return () => window.removeEventListener("popstate", listener);
}
