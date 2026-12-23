"use client";

import { useState } from "react";
import { Download } from "lucide-react";
import { Button } from "@/components/ui";
import { getIdToken } from "@/lib/auth";

/** Download the admin backup (GET /api/admin/export) as a file; the request carries the sign-in token. */
export default function ExportBackup() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run() {
    setBusy(true);
    setError(null);
    try {
      const token = await getIdToken();
      const res = await fetch("/api/admin/export", { headers: token ? { Authorization: `Bearer ${token}` } : {} });
      if (!res.ok) throw new Error(String(res.status));
      const blob = await res.blob();
      const header = res.headers.get("Content-Disposition") ?? "";
      const name =
        /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(header)?.[1] ??
        `trailblaze-backup-${new Date().toISOString().slice(0, 10)}.json`;
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = decodeURIComponent(name);
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      setError("Couldn't download the backup. Please try again.");
    }
    setBusy(false);
  }

  return (
    <div className="flex flex-wrap items-center gap-3">
      <Button variant="secondary" size="sm" loading={busy} onClick={() => void run()} data-testid="export-backup">
        <Download className="size-4" aria-hidden="true" />
        Export backup
      </Button>
      {error && (
        <p role="alert" className="text-sm text-danger" data-testid="export-error">
          {error}
        </p>
      )}
    </div>
  );
}
