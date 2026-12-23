"use client";

import { useState } from "react";
import { setUserAiEnabled, type AdminUser } from "@/lib/adminApi";
import { AdminData, dateOnly, dateTime, TableScroll, TD, TH } from "./shared";

function Switch({ checked, label, onChange }: { checked: boolean; label: string; onChange: (next: boolean) => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className="inline-flex h-11 w-14 items-center justify-center rounded-sm"
    >
      <span
        aria-hidden="true"
        className={`flex h-6 w-11 items-center rounded-full border px-0.5 transition-colors duration-200 ${
          checked ? "justify-end border-accent bg-accent" : "justify-start border-border-strong bg-surface-2"
        }`}
      >
        <span className={`size-4 rounded-full ${checked ? "bg-on-accent" : "bg-border-strong"}`} />
      </span>
    </button>
  );
}

function UsersTable({ initial }: { initial: AdminUser[] }) {
  const [rows, setRows] = useState(initial);
  const [error, setError] = useState<string | null>(null);

  async function toggle(u: AdminUser, next: boolean) {
    setError(null);
    const patch = (v: boolean) => setRows((cur) => cur.map((r) => (r.uid === u.uid ? { ...r, ai_enabled: v } : r)));
    patch(next); // optimistic
    const res = await setUserAiEnabled(u.uid, next);
    if (res.status === "error") {
      patch(!next); // roll back
      setError(`Couldn't change AI access for ${u.name || u.email}. ${res.message}`);
    }
  }

  return (
    <div className="space-y-2">
      {error && (
        <p role="alert" data-testid="users-error" className="text-sm text-danger">
          {error}
        </p>
      )}
      <TableScroll label="Users">
        <table className="w-full min-w-200">
          <caption className="sr-only">Users, newest first</caption>
          <thead className="border-b border-border">
            <tr>
              <th scope="col" className={TH}>Name</th>
              <th scope="col" className={TH}>Email</th>
              <th scope="col" className={TH}>Joined</th>
              <th scope="col" className={TH}>Last seen</th>
              <th scope="col" className={TH}>AI today</th>
              <th scope="col" className={TH}>AI total</th>
              <th scope="col" className={TH}>Reviews</th>
              <th scope="col" className={TH}>AI access</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((u) => (
              <tr key={u.uid} className="border-b border-border last:border-b-0" data-testid="user-row">
                <td className={TD}>
                  {u.name || "No name"}
                  {u.is_admin && <span className="ml-1 text-muted">(admin)</span>}
                </td>
                <td className={TD}>{u.email}</td>
                <td className={`${TD} whitespace-nowrap`}>{dateOnly(u.created_at)}</td>
                <td className={`${TD} whitespace-nowrap`}>{dateTime(u.last_seen_at)}</td>
                <td className={TD}>{u.ai_calls_today}</td>
                <td className={TD}>{u.ai_calls_total}</td>
                <td className={TD}>{u.reviews_count}</td>
                <td className="px-1 py-0">
                  <Switch
                    checked={u.ai_enabled}
                    label={`AI access for ${u.name || u.email}`}
                    onChange={(next) => void toggle(u, next)}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableScroll>
    </div>
  );
}

export default function Users() {
  return (
    <AdminData<AdminUser[]>
      path="users"
      title="Users"
      isEmpty={(d) => d.length === 0}
      emptyTitle="No users yet"
      emptyText="People who sign in show up here."
    >
      {(rows) => <UsersTable initial={rows} />}
    </AdminData>
  );
}
