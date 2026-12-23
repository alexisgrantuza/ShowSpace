import test from "node:test";
import assert from "node:assert/strict";
import {
  LIMITS,
  maxPrototypesPerUser,
  storageQuotaBytes,
  validatePrototypeInput,
  validatePrototypePatchInput,
  validateTokenInput,
  writeRateLimit
} from "../lib/validation.mjs";
import { findSecretMatches } from "../scripts/check-secrets.mjs";

const DOC = "<!doctype html><html><body><p>Hello</p></body></html>";

function throwsApi(fn, status, pattern) {
  assert.throws(fn, (error) => {
    assert.equal(error.status, status);
    assert.match(error.message, pattern);
    return true;
  });
}

test("validatePrototypeInput applies defaults and trims fields", () => {
  const values = validatePrototypeInput({
    title: "  Title  ",
    project: "  Project ",
    description: "  Summary ",
    html: DOC,
    idempotencyKey: "  key-1 "
  });
  assert.deepEqual(values, {
    title: "Title",
    project: "Project",
    description: "Summary",
    html: DOC,
    visibility: "private",
    expiresAt: null,
    idempotencyKey: "key-1"
  });
});

test("validatePrototypeInput enforces HTML presence, completeness, and the 2 MB limit", () => {
  throwsApi(() => validatePrototypeInput({ title: "No html" }), 400, /Prototype HTML is required/);
  throwsApi(() => validatePrototypeInput({ title: "Blank", html: "   " }), 400, /Prototype HTML is required/);
  throwsApi(() => validatePrototypeInput({ title: "Fragment", html: "<div>only a fragment</div>" }), 400, /complete HTML document/);
  throwsApi(() => validatePrototypeInput({ title: "", html: DOC }), 400, /Title is required/);

  const prefix = "<!doctype html><html><body>";
  const suffix = "</body></html>";
  const exact = prefix + "x".repeat(LIMITS.MAX_HTML_BYTES - prefix.length - suffix.length) + suffix;
  assert.equal(Buffer.byteLength(exact, "utf8"), 2 * 1024 * 1024);
  assert.equal(validatePrototypeInput({ title: "Exact", html: exact }).html, exact);

  const over = prefix + "x".repeat(LIMITS.MAX_HTML_BYTES - prefix.length - suffix.length + 1) + suffix;
  throwsApi(() => validatePrototypeInput({ title: "Over", html: over }), 413, /2 MB or smaller per prototype/);

  const multibyteOver = prefix + "é".repeat(LIMITS.MAX_HTML_BYTES / 2) + suffix;
  throwsApi(() => validatePrototypeInput({ title: "Multibyte", html: multibyteOver }), 413, /2 MB or smaller/);
});

test("validatePrototypeInput validates visibility, expiration, and idempotency key", () => {
  throwsApi(
    () => validatePrototypeInput({ title: "Bad", html: DOC, visibility: "team" }),
    400,
    /private, workspace, or public_link/
  );
  throwsApi(
    () => validatePrototypeInput({ title: "Past", html: DOC, expiresAt: "2020-01-01T00:00:00Z" }),
    400,
    /future/
  );
  const future = new Date(Date.now() + 60_000).toISOString();
  assert.equal(validatePrototypeInput({ title: "Future", html: DOC, expiresAt: future }).expiresAt, future);
  throwsApi(
    () => validatePrototypeInput({ title: "Key", html: DOC, idempotencyKey: "k".repeat(LIMITS.MAX_IDEMPOTENCY_KEY + 1) }),
    400,
    /Idempotency key/
  );
});

test("validatePrototypePatchInput requires at least one field and allows clearing expiration", () => {
  throwsApi(() => validatePrototypePatchInput({}), 400, /at least one field/);
  throwsApi(() => validatePrototypePatchInput({ unknown: true }), 400, /at least one field/);
  const future = new Date(Date.now() + 60_000).toISOString();
  const patch = validatePrototypePatchInput({
    title: " New ",
    description: "",
    expiresAt: null,
    visibility: "workspace",
    html: DOC
  });
  assert.deepEqual(patch, {
    title: "New",
    description: "",
    expiresAt: null,
    visibility: "workspace",
    html: DOC
  });
  assert.equal(validatePrototypePatchInput({ expiresAt: future }).expiresAt, future);
  throwsApi(() => validatePrototypePatchInput({ visibility: "" }), 400, /private, workspace, or public_link/);
});

test("validateTokenInput requires a label and a future expiration", () => {
  throwsApi(() => validateTokenInput({}), 400, /Token label/);
  throwsApi(() => validateTokenInput({ label: "x".repeat(LIMITS.MAX_TOKEN_LABEL + 1) }), 400, /Token label/);
  const future = new Date(Date.now() + 60_000).toISOString();
  assert.deepEqual(validateTokenInput({ label: " Codex ", expiresAt: future }), { label: "Codex", expiresAt: future });
  assert.deepEqual(validateTokenInput({ label: "Codex" }), { label: "Codex", expiresAt: null });
  throwsApi(() => validateTokenInput({ label: "Codex", expiresAt: "2020-01-01T00:00:00Z" }), 400, /future/);
});

test("quota and rate-limit limits are env-overridable with safe fallbacks", async () => {
  assert.equal(maxPrototypesPerUser(), LIMITS.MAX_PROTOTYPES);
  assert.equal(storageQuotaBytes(), LIMITS.QUOTA_BYTES);
  assert.equal(writeRateLimit(), LIMITS.RATE_WRITES);

  const previous = {
    prototypes: process.env.SHOWSPACE_MAX_PROTOTYPES,
    storage: process.env.SHOWSPACE_STORAGE_QUOTA_BYTES,
    rate: process.env.SHOWSPACE_RATE_LIMIT_WRITES
  };
  process.env.SHOWSPACE_MAX_PROTOTYPES = "7";
  process.env.SHOWSPACE_STORAGE_QUOTA_BYTES = "12345";
  process.env.SHOWSPACE_RATE_LIMIT_WRITES = "3";
  try {
    assert.equal(maxPrototypesPerUser(), 7);
    assert.equal(storageQuotaBytes(), 12345);
    assert.equal(writeRateLimit(), 3);
    process.env.SHOWSPACE_MAX_PROTOTYPES = "not-a-number";
    process.env.SHOWSPACE_STORAGE_QUOTA_BYTES = "0";
    process.env.SHOWSPACE_RATE_LIMIT_WRITES = "-5";
    assert.equal(maxPrototypesPerUser(), LIMITS.MAX_PROTOTYPES);
    assert.equal(storageQuotaBytes(), LIMITS.QUOTA_BYTES);
    assert.equal(writeRateLimit(), LIMITS.RATE_WRITES);
  } finally {
    for (const [name, value] of Object.entries({
      SHOWSPACE_MAX_PROTOTYPES: previous.prototypes,
      SHOWSPACE_STORAGE_QUOTA_BYTES: previous.storage,
      SHOWSPACE_RATE_LIMIT_WRITES: previous.rate
    })) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

test("secret guard detects real-looking keys but ignores placeholders", () => {
  assert.deepEqual(findSecretMatches("SHOWSPACE_API_TOKEN=ss_live_replace-with-token\nSUPABASE_SECRET_KEY=replace-with-your-key"), []);
  assert.deepEqual(findSecretMatches("sb_secret_… is a placeholder"), []);

  const fakeToken = "ss_" + "live_" + "a".repeat(30);
  const fakeSecret = "sb_" + "secret_" + "B".repeat(25);
  const matches = findSecretMatches(`first line\n${fakeToken}\nthird\n${fakeSecret}`);
  assert.deepEqual(matches, [
    { pattern: "showspace-api-token", line: 2 },
    { pattern: "supabase-secret-key", line: 4 }
  ]);
});
