"use client";

import { useState } from "react";
import { Button, Card, Chip } from "@/components/ui";
import { decideAccessRequest, type AccessRequest } from "@/lib/adminApi";
import { AdminData, dateOnly } from "./shared";

function Body({ initial }: { initial: AccessRequest[] }) {
  const [rows, setRows] = useState(initial);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function decide(r: AccessRequest, decision: "approve" | "deny") {
    setBusy(r.uid);
    setError(null);
    const res = await decideAccessRequest(r.uid, decision);
    setBusy(null);
    if (res.status === "error") {
      setError(`Couldn't ${decision} that request. ${res.message}`);
      return;
    }
    setRows((cur) => cur.map((x) => (x.uid === r.uid ? { ...x, status: res.data.status } : x)));
  }

  return (
    <div className="space-y-2">
      {error && (
        <p role="alert" data-testid="requests-error" className="text-sm text-danger">
          {error}
        </p>
      )}
      <ul className="space-y-2">
        {rows.map((r) => (
          <li key={r.uid}>
            <Card className="space-y-1" data-testid="access-request">
              <p className="text-sm font-semibold text-text">
                {r.name || "No name"} <span className="font-normal text-muted">{`· ${r.email} · ${dateOnly(r.created_at)}`}</span>
              </p>
              {r.note && <p className="text-sm text-text">&quot;{r.note}&quot;</p>}
              {r.status === "pending" ? (
                <div className="flex gap-2 pt-1">
                  <Button
                    size="sm"
                    loading={busy === r.uid}
                    onClick={() => void decide(r, "approve")}
                    aria-label={`Approve ${r.name || r.email}`}
                    data-testid="request-approve"
                  >
                    Approve
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={busy === r.uid}
                    onClick={() => void decide(r, "deny")}
                    aria-label={`Deny ${r.name || r.email}`}
                    data-testid="request-deny"
                  >
                    Deny
                  </Button>
                </div>
              ) : (
                <p className="text-sm text-muted" data-testid="request-status">
                  {r.status === "approved" ? "Approved" : "Denied"}
                </p>
              )}
            </Card>
          </li>
        ))}
      </ul>
    </div>
  );
}

export default function AccessRequests() {
  const [filter, setFilter] = useState<"pending" | "all">("pending");
  return (
    <div className="space-y-3">
      <div role="group" aria-label="Filter requests" className="flex gap-2">
        <Chip selected={filter === "pending"} onClick={() => setFilter("pending")}>
          Waiting
        </Chip>
        <Chip selected={filter === "all"} onClick={() => setFilter("all")}>
          All
        </Chip>
      </div>
      <AdminData<AccessRequest[]>
        key={filter}
        path={`access-requests?status=${filter}`}
        title="Access requests"
        isEmpty={(d) => d.length === 0}
        emptyTitle={filter === "pending" ? "No requests waiting" : "No requests yet"}
        emptyText="People who ask for Ask AI access show up here."
      >
        {(rows) => <Body initial={rows} />}
      </AdminData>
    </div>
  );
}
