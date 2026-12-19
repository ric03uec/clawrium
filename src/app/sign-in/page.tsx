import { AuthCard } from "@/design-system/auth-card";
import { Field } from "@/design-system/field";
import { Input } from "@/design-system/input";
import { Button } from "@/design-system/button";
export default function SignInPreview() { return <AuthCard trackingId="sign-in.auth-card.root" title="Admin sign in" subtitle="Preview only — authentication is delivered in #1098"><Field trackingId="sign-in.field.admin-email" label="Administrator email" htmlFor="admin-email"><Input id="admin-email" trackingId="sign-in.input.admin-email" type="email" placeholder="admin@example.test" /></Field><Button trackingId="sign-in.button.submit" disabled>Sign in</Button></AuthCard>; }
