// A message left in session storage for the page that opens next. It is read
// after hydration: reading it while rendering makes the first client render
// differ from the exported page, and React then drops what was read.
import { useEffect, useState } from "react";

export function useFlash(key: string) {
  const [value, setValue] = useState("");
  useEffect(() => {
    const timer = window.setTimeout(() => {
      const stored = window.sessionStorage.getItem(key);
      if (stored === null) return;
      window.sessionStorage.removeItem(key);
      setValue(stored);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [key]);
  return value;
}
