import assert from "node:assert/strict";
import { test } from "node:test";
import { chooseAuthDomain, isStandalone } from "./standalone.ts";

const ENV = "project.firebaseapp.com";

test("browser tab keeps the configured authDomain (popup flow)", () => {
  assert.equal(chooseAuthDomain(false, ENV, "app.example.com"), ENV);
});

test("installed app uses its own host as authDomain", () => {
  assert.equal(chooseAuthDomain(true, ENV, "app.example.com"), "app.example.com");
  assert.equal(chooseAuthDomain(true, undefined, "app.example.com"), "app.example.com");
});

test("installed app without a host falls back to the configured authDomain", () => {
  assert.equal(chooseAuthDomain(true, ENV, ""), ENV);
});

test("isStandalone reads display-mode and the iOS flag", () => {
  const g = globalThis as Record<string, unknown>;
  const set = (matches: boolean, ios?: boolean) => {
    g.window = { matchMedia: () => ({ matches }) };
    Object.defineProperty(globalThis, "navigator", { value: { standalone: ios }, configurable: true });
  };
  try {
    set(true);
    assert.equal(isStandalone(), true);
    set(false, true);
    assert.equal(isStandalone(), true);
    set(false, false);
    assert.equal(isStandalone(), false);
  } finally {
    delete g.window;
  }
});
