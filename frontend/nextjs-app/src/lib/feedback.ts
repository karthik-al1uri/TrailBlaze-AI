/** A usable feedback-form link: a valid https:// URL, else null (the link is then not rendered). */
export function feedbackUrl(value: string | null | undefined): string | null {
  const v = (value ?? "").trim();
  if (!v) return null;
  try {
    const u = new URL(v);
    return u.protocol === "https:" && u.hostname ? u.href : null;
  } catch {
    return null;
  }
}
