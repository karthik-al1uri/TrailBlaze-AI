/** Age of a timestamp. A clock a little ahead of the server never shows a negative age. */
export function timeAgo(isoString: string, now: number = Date.now()): string {
  const diff = now - new Date(isoString).getTime();
  if (Number.isNaN(diff)) return "";
  const mins = Math.max(0, Math.floor(diff / 60000));
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}
