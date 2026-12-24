"use client";

import { FormEvent, useEffect, useRef, useState } from "react";
import { AuthCard } from "@/design-system/auth-card";
import { Field } from "@/design-system/field";
import { Input } from "@/design-system/input";
import { Button } from "@/design-system/button";
export default function SignIn() {
  const [password, setPassword] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const submitting = useRef(false);
  useEffect(() => { fetch("/api/auth/session", { credentials: "same-origin", cache: "no-store" }).then((r) => { if (r.ok) window.location.replace("/sandboxes"); }).catch(() => undefined); }, []);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (submitting.current) return; submitting.current = true; setPending(true); setError("");
    try {
      const response = await fetch("/api/auth/sign-in", { method: "POST", headers: { "Content-Type": "application/json" }, credentials: "same-origin", body: JSON.stringify({ username: "admin", password }) });
      if (!response.ok) throw new Error("Unable to sign in. Check your password and try again.");
      // A full navigation discards any unauthenticated static-page state.
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination
      window.location.href = "/sandboxes";
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Unable to sign in."); setPending(false); submitting.current = false; }
  }
  return <AuthCard trackingId="sign-in.auth-card.root" title="Admin sign in" subtitle="Sign in to manage Clawrium">
    <form onSubmit={submit} aria-describedby={error ? "sign-in-error" : undefined}>
      <Field trackingId="sign-in.field.username" label="Administrator username" htmlFor="username"><Input id="username" trackingId="sign-in.input.username" autoComplete="username" value="admin" readOnly /></Field>
      <Field trackingId="sign-in.field.password" label="Password" htmlFor="password"><Input id="password" trackingId="sign-in.input.password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required /></Field>
      {error && <p id="sign-in-error" role="alert">{error}</p>}
      <Button trackingId="sign-in.button.submit" type="submit" disabled={pending}>{pending ? "Signing in…" : "Sign in"}</Button>
    </form>
  </AuthCard>;
}
