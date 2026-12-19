import { AuthCard } from "@/design-system/auth-card";
import { Field } from "@/design-system/field";
import { Input } from "@/design-system/input";
import { Button } from "@/design-system/button";
export default function SignInPreview() {
  return (
    <AuthCard
      trackingId="sign-in.auth-card.root"
      title="Admin sign in"
      subtitle="Preview only — authentication is delivered in #1098"
    >
      <Field
        trackingId="sign-in.field.username"
        label="Administrator username"
        htmlFor="username"
      >
        <Input
          id="username"
          trackingId="sign-in.input.username"
          autoComplete="username"
          placeholder="admin"
        />
      </Field>
      <Field
        trackingId="sign-in.field.password"
        label="Password"
        htmlFor="password"
      >
        <Input
          id="password"
          trackingId="sign-in.input.password"
          type="password"
          autoComplete="current-password"
          placeholder="••••••••"
        />
      </Field>
      <Button trackingId="sign-in.button.submit" disabled>
        Sign in (preview only)
      </Button>
    </AuthCard>
  );
}
