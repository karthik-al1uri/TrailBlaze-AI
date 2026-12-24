"use client";

import type { AdminClientError, AdminFeedback, AdminTopTrail } from "@/lib/adminApi";
import { AdminData, dateTime, TableScroll, TD, TH } from "./shared";

export function ClientErrors() {
  return (
    <AdminData<AdminClientError[]>
      path="client-errors?limit=100"
      title="App errors"
      isEmpty={(d) => d.length === 0}
      emptyTitle="No errors"
      emptyText="Nothing has gone wrong in people's browsers lately."
    >
      {(rows) => (
        <TableScroll label="App errors">
          <table className="w-full min-w-200">
            <caption className="sr-only">App errors, newest first</caption>
            <thead className="border-b border-border">
              <tr>
                <th scope="col" className={TH}>When</th>
                <th scope="col" className={TH}>Kind</th>
                <th scope="col" className={TH}>Message</th>
                <th scope="col" className={TH}>Page</th>
                <th scope="col" className={TH}>Version</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((e, i) => (
                <tr key={e._id ?? `${e.created_at}-${i}`} className="border-b border-border last:border-b-0">
                  <td className={`${TD} whitespace-nowrap`}>{dateTime(e.created_at)}</td>
                  <td className={TD}>{e.kind}</td>
                  <td className={TD}>{e.message}</td>
                  <td className={TD}>{e.page}</td>
                  <td className={TD}>{e.app_version}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableScroll>
      )}
    </AdminData>
  );
}

export function FeedbackList() {
  return (
    <AdminData<AdminFeedback[]>
      path="feedback?limit=100"
      title="Feedback"
      isEmpty={(d) => d.length === 0}
      emptyTitle="No feedback yet"
      emptyText="Messages from Report a problem show up here."
    >
      {(rows) => (
        <TableScroll label="Feedback">
          <table className="w-full min-w-160">
            <caption className="sr-only">Feedback messages, newest first</caption>
            <thead className="border-b border-border">
              <tr>
                <th scope="col" className={TH}>When</th>
                <th scope="col" className={TH}>Message</th>
                <th scope="col" className={TH}>Page</th>
                <th scope="col" className={TH}>Version</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((f, i) => (
                <tr key={f._id ?? `${f.created_at}-${i}`} className="border-b border-border last:border-b-0">
                  <td className={`${TD} whitespace-nowrap`}>{dateTime(f.created_at)}</td>
                  <td className={TD}>{f.message}</td>
                  <td className={TD}>{f.page}</td>
                  <td className={TD}>{f.app_version}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableScroll>
      )}
    </AdminData>
  );
}

export function TopTrails() {
  return (
    <AdminData<AdminTopTrail[]>
      path="top-trails?days=30&limit=20"
      title="Top trails"
      isEmpty={(d) => d.length === 0}
      emptyTitle="No trail views yet"
      emptyText="The most opened trails show up here."
    >
      {(rows) => (
        <TableScroll label="Top trails">
          <table className="w-full min-w-100">
            <caption className="sr-only">Most opened trails, last 30 days</caption>
            <thead className="border-b border-border">
              <tr>
                <th scope="col" className={TH}>Trail</th>
                <th scope="col" className={TH}>Views</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((t) => (
                <tr key={t.trail_id} className="border-b border-border last:border-b-0">
                  <td className={TD}>{t.name}</td>
                  <td className={TD}>{t.views}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableScroll>
      )}
    </AdminData>
  );
}
