import { AuthCard } from "@/design-system/auth-card";
import { Field } from "@/design-system/field";
import { Input } from "@/design-system/input";
import { Button } from "@/design-system/button";
export default function SignInPreview() { return <AuthCard trackingId="sign-in.auth-card" title="Sign in" subtitle="Preview only — authentication is delivered in #1098"><Field trackingId="sign-in.email-field" label="Email" htmlFor="email"><Input id="email" trackingId="sign-in.email" type="email" placeholder="admin@example.test" /></Field><Button trackingId="sign-in.submit" disabled>Sign in</Button></AuthCard>; }
