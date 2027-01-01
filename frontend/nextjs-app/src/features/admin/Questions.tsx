"use client";

import { Card } from "@/components/ui";
import type { AdminQuestions } from "@/lib/adminApi";
import { AdminData, dateOnly, TableScroll, TD, TH } from "./shared";

const REASON_LABEL: Record<string, string> = {
  wrong_trail: "Wrong trail",
  wrong_facts: "Wrong facts",
  not_helpful: "Not helpful",
  unsafe: "Unsafe advice",
  other: "Something else",
};

function QuestionsBody({ q }: { q: AdminQuestions }) {
  return (
    <div className="space-y-4">
      <section aria-label="Top questions" className="space-y-2">
        <h2 className="text-base font-semibold text-text">Top questions</h2>
        {q.top.length === 0 ? (
          <p className="text-sm text-muted">No questions in this period.</p>
        ) : (
          <TableScroll label="Top questions">
            <table className="w-full min-w-100">
              <thead className="border-b border-border">
                <tr>
                  <th scope="col" className={TH}>Question</th>
                  <th scope="col" className={TH}>Times asked</th>
                </tr>
              </thead>
              <tbody>
                {q.top.map((r) => (
                  <tr key={r.question} className="border-b border-border last:border-b-0">
                    <td className={TD}>{r.question}</td>
                    <td className={TD}>{r.count}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableScroll>
        )}
      </section>

      {(q.recent ?? []).length > 0 && (
        <section aria-label="Recent answers" className="space-y-2">
          <h2 className="text-base font-semibold text-text">Recent answers</h2>
          <TableScroll label="Recent answers">
            <table className="w-full min-w-100">
              <thead className="border-b border-border">
                <tr>
                  <th scope="col" className={TH}>Question</th>
                  <th scope="col" className={TH}>Model</th>
                  <th scope="col" className={TH}>Date</th>
                </tr>
              </thead>
              <tbody>
                {(q.recent ?? []).map((r, i) => (
                  <tr key={`${r.created_at}-${i}`} className="border-b border-border last:border-b-0">
                    <td className={TD}>{r.question}</td>
                    <td className={TD} data-testid="answer-model">
                      {r.model ?? "n/a"}
                      {r.fallback_reason ? ` (fallback: ${r.fallback_reason})` : ""}
                    </td>
                    <td className={TD}>{dateOnly(r.created_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableScroll>
        </section>
      )}

      <section aria-label="Thumbs down" className="space-y-2">
        <h2 className="text-base font-semibold text-text">Answers marked as bad</h2>
        {q.thumbs_down.length === 0 ? (
          <p className="text-sm text-muted">No thumbs down in this period.</p>
        ) : (
          <ul className="space-y-2">
            {q.thumbs_down.map((t, i) => (
              <li key={`${t.created_at}-${i}`}>
                <Card className="space-y-1">
                  <p className="text-sm font-semibold text-text">{t.question}</p>
                  <p className="text-sm text-muted">{t.answer_snippet}</p>
                  <p className="text-sm text-text">
                    {t.reason ? (REASON_LABEL[t.reason] ?? t.reason) : "No reason given"}
                    <span className="text-muted">{` · ${dateOnly(t.created_at)}${t.model ? ` · ${t.model}` : ""}`}</span>
                  </p>
                  {t.comment && <p className="text-sm text-text">&quot;{t.comment}&quot;</p>}
                </Card>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

export default function Questions() {
  return (
    <AdminData<AdminQuestions>
      path="questions?days=30&limit=20"
      title="Questions"
      isEmpty={(d) => d.top.length === 0 && d.thumbs_down.length === 0 && (d.recent ?? []).length === 0}
      emptyTitle="No questions yet"
      emptyText="Ask AI questions and thumbs down show up here."
    >
      {(q) => <QuestionsBody q={q} />}
    </AdminData>
  );
}
