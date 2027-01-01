/** Admin dashboard API (GET/PATCH/POST /api/admin/*). Every call needs the admin's sign-in. */
import { apiFetch, type ApiResult } from "./apiFetch";
import type { AccuracyCounts, ConditionTag, FeedbackReason } from "./api";

export interface AiDay {
  day: string;
  calls: number;
  input_tokens: number;
  output_tokens: number;
  cost_usd: number;
}

export interface AdminOverview {
  users_total: number;
  users_ai_enabled: number;
  active_users_7d: number;
  ai_by_day: AiDay[];
  ai_cost_total_usd: number;
  /** Calls today per answering model (model name and counts only). */
  ai_models_today?: { model: string; calls: number; fallbacks: number }[];
  thumbs: { up: number; down: number; up_rate: number | null };
  reviews_total: number;
  reviews_reported: number;
  client_errors_7d: number;
  feedback_new: number;
  access_requests_pending?: number;
}

export interface AdminUser {
  uid: string;
  name: string;
  email: string;
  photo_url?: string | null;
  created_at: string;
  last_seen_at?: string | null;
  ai_enabled: boolean;
  is_admin?: boolean;
  ai_calls_today: number;
  ai_calls_total: number;
  reviews_count: number;
}

export interface AdminQuestions {
  top: { question: string; count: number }[];
  /** Latest answered questions with the model that answered (model name only). */
  recent?: { question: string; model: string | null; fallback_reason?: string | null; created_at: string }[];
  thumbs_down: {
    model?: string | null;
    question: string;
    answer_snippet: string;
    reason: FeedbackReason | null;
    comment?: string | null;
    created_at: string;
  }[];
}

export type ReviewFilter = "all" | "reported" | "hidden";

export interface AdminReview {
  id: string;
  trail_id: string;
  trail_name: string;
  rating: number;
  body?: string;
  accuracy?: Partial<Record<"length" | "difficulty" | "conditions", string>>;
  condition_tags?: ConditionTag[];
  report_count: number;
  hidden: boolean;
  created_at: string;
}

export interface AdminReviews {
  accuracy?: AccuracyCounts;
  reviews: AdminReview[];
}

export interface AdminClientError {
  _id?: string;
  kind: string;
  message: string;
  stack?: string;
  page?: string;
  trail_id?: string | null;
  viewport?: string;
  app_version?: string;
  api_path?: string | null;
  status?: number | null;
  created_at: string;
}

export interface AdminFeedback {
  _id?: string;
  message: string;
  page?: string;
  trail_id?: string | null;
  viewport?: string;
  app_version?: string;
  status?: string;
  created_at: string;
}

export interface AdminTopTrail {
  trail_id: string;
  name: string;
  views: number;
}

export const adminGet = <T>(path: string): Promise<ApiResult<T>> =>
  apiFetch<T>(`/api/admin/${path}`, { auth: "required" });

export const setUserAiEnabled = (uid: string, ai_enabled: boolean): Promise<ApiResult<AdminUser>> =>
  apiFetch<AdminUser>(`/api/admin/users/${encodeURIComponent(uid)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ai_enabled }),
    auth: "required",
  });

export const setReviewHidden = (id: string, hidden: boolean): Promise<ApiResult<{ id: string; hidden: boolean }>> =>
  apiFetch(`/api/admin/reviews/${encodeURIComponent(id)}/hide`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ hidden }),
    auth: "required",
  });

export interface AccessRequest {
  uid: string;
  name: string;
  email: string;
  note?: string | null;
  status: "pending" | "approved" | "denied";
  created_at: string;
  decided_at?: string | null;
}

export const decideAccessRequest = (
  uid: string,
  decision: "approve" | "deny",
): Promise<ApiResult<{ uid: string; status: AccessRequest["status"]; ai_enabled: boolean }>> =>
  apiFetch(`/api/admin/access-requests/${encodeURIComponent(uid)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ decision }),
    auth: "required",
  });
