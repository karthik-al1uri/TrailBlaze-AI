import assert from "node:assert/strict";
import { test } from "node:test";
import { feedbackUrl } from "./feedback.ts";

test("accepts https URLs", () => {
  assert.equal(feedbackUrl("https://forms.example.com/abc"), "https://forms.example.com/abc");
  assert.equal(feedbackUrl("  https://forms.example.com/abc  "), "https://forms.example.com/abc");
});

test("rejects empty, missing and whitespace values", () => {
  assert.equal(feedbackUrl(""), null);
  assert.equal(feedbackUrl("   "), null);
  assert.equal(feedbackUrl(undefined), null);
  assert.equal(feedbackUrl(null), null);
});

test("rejects non-https and malformed values", () => {
  assert.equal(feedbackUrl("http://forms.example.com/abc"), null);
  assert.equal(feedbackUrl("javascript:alert(1)"), null);
  assert.equal(feedbackUrl("mailto:a@b.com"), null);
  assert.equal(feedbackUrl("forms.example.com/abc"), null);
  assert.equal(feedbackUrl("https://"), null);
});
