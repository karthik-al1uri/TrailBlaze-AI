"use client";

import { Button, Card } from "@/components/ui";
import { useAuth } from "@/lib/auth";

/** A card that asks the visitor to sign in; the button opens the sign-in sheet. */
export default function SignInPrompt({
  title,
  text,
  testId = "signin-prompt",
  className,
  headingLevel = 3,
}: {
  title: string;
  text: string;
  testId?: string;
  className?: string;
  headingLevel?: 2 | 3;
}) {
  const auth = useAuth();
  const Heading = headingLevel === 2 ? "h2" : "h3";
  return (
    <Card className={className} data-testid={testId}>
      <Heading className="text-base font-semibold text-text">{title}</Heading>
      <p className="mt-1 text-sm text-muted">{text}</p>
      <Button variant="secondary" onClick={auth.signIn} data-testid={`${testId}-button`} className="mt-3">
        Sign in
      </Button>
    </Card>
  );
}
