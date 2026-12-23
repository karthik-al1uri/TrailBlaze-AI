"use client";

import { Button, Card } from "@/components/ui";
import { useAuth } from "@/lib/auth";

/** A card that asks the visitor to sign in; the button opens the sign-in sheet. */
export default function SignInPrompt({
  title,
  text,
  testId = "signin-prompt",
  className,
}: {
  title: string;
  text: string;
  testId?: string;
  className?: string;
}) {
  const auth = useAuth();
  return (
    <Card className={className} data-testid={testId}>
      <h3 className="text-base font-semibold text-text">{title}</h3>
      <p className="mt-1 text-sm text-muted">{text}</p>
      <Button variant="secondary" onClick={auth.signIn} data-testid={`${testId}-button`} className="mt-3">
        Sign in
      </Button>
    </Card>
  );
}
