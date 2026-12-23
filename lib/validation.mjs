import { ApiError } from "./errors.mjs";

// Single source of truth for prototype payload rules, shared by the hosted
// store, the local server, and (via these constants) the MCP input schemas.
export const LIMITS = Object.freeze({
  MAX_HTML_BYTES: 2 * 1024 * 1024,
  MAX_TITLE: 120,
  MAX_PROJECT: 120,
  MAX_DESCRIPTION: 500,
  MAX_TOKEN_LABEL: 80,
  MAX_IDEMPOTENCY_KEY: 128,
  LIST_LIMIT_DEFAULT: 50,
  LIST_LIMIT_MAX: 100,
  MAX_PROTOTYPES: 100,
  QUOTA_BYTES: 100 * 1024 * 1024,
  RATE_WINDOW_MS: 60_000,
  RATE_WRITES: 20,
  DEDUPE_WINDOW_MS: 5 * 60_000
});

export const VISIBILITIES = Object.freeze(["private", "workspace", "public_link"]);

function envPositiveInteger(name, fallback) {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

export function maxPrototypesPerUser() {
  return envPositiveInteger("SHOWSPACE_MAX_PROTOTYPES", LIMITS.MAX_PROTOTYPES);
}

export function storageQuotaBytes() {
  return envPositiveInteger("SHOWSPACE_STORAGE_QUOTA_BYTES", LIMITS.QUOTA_BYTES);
}

export function writeRateLimit() {
  return envPositiveInteger("SHOWSPACE_RATE_LIMIT_WRITES", LIMITS.RATE_WRITES);
}

function formatLimit(bytes) {
  return bytes % (1024 * 1024) === 0 ? `${bytes / (1024 * 1024)} MB` : `${Math.round(bytes / 1024)} KB`;
}

function validateHtml(value) {
  if (typeof value !== "string" || !value.trim()) {
    throw new ApiError(400, "Prototype HTML is required.");
  }
  const bytes = Buffer.byteLength(value, "utf8");
  if (bytes > LIMITS.MAX_HTML_BYTES) {
    throw new ApiError(
      413,
      `Prototype HTML is ${Math.round(bytes / 1024)} KB; the limit is ${formatLimit(LIMITS.MAX_HTML_BYTES)} or smaller per prototype. Reduce embedded images, fonts, or scripts, or split the prototype into smaller pages.`
    );
  }
  if (!/<html[\s>]/i.test(value) && !/<!doctype html/i.test(value)) {
    throw new ApiError(400, "Prototype must contain a complete HTML document.");
  }
  return value;
}

function validateVisibility(value, { allowDefault = false } = {}) {
  if (allowDefault && (value === undefined || value === null || value === "")) return "private";
  if (typeof value !== "string" || !VISIBILITIES.includes(value)) {
    throw new ApiError(400, "Visibility must be private, workspace, or public_link.");
  }
  return value;
}

function validateExpiresAt(value) {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string") throw new ApiError(400, "Expiration must be an ISO-8601 timestamp.");
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) throw new ApiError(400, "Expiration must be an ISO-8601 timestamp.");
  if (timestamp <= Date.now()) throw new ApiError(400, "Expiration must be in the future.");
  return new Date(timestamp).toISOString();
}

function validateIdempotencyKey(value) {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string") throw new ApiError(400, "Idempotency key must be a string.");
  const key = value.trim();
  if (!key) return null;
  if (key.length > LIMITS.MAX_IDEMPOTENCY_KEY) {
    throw new ApiError(400, `Idempotency key must be ${LIMITS.MAX_IDEMPOTENCY_KEY} characters or fewer.`);
  }
  return key;
}

function validateTitle(value) {
  const title = typeof value === "string" ? value.trim() : "";
  if (!title || title.length > LIMITS.MAX_TITLE) {
    throw new ApiError(400, `Title is required and must be ${LIMITS.MAX_TITLE} characters or fewer.`);
  }
  return title;
}

function validateProject(value) {
  if (value === undefined || value === null) return "Codex project";
  if (typeof value !== "string") throw new ApiError(400, "Project must be a string.");
  const project = value.trim();
  if (project.length > LIMITS.MAX_PROJECT) {
    throw new ApiError(400, `Project must be ${LIMITS.MAX_PROJECT} characters or fewer.`);
  }
  return project || "Codex project";
}

function validateDescription(value) {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string") throw new ApiError(400, "Description must be a string.");
  const description = value.trim();
  if (description.length > LIMITS.MAX_DESCRIPTION) {
    throw new ApiError(400, `Description must be ${LIMITS.MAX_DESCRIPTION} characters or fewer.`);
  }
  return description;
}

function hasOwn(object, key) {
  return Object.prototype.hasOwnProperty.call(object, key);
}

export function validatePrototypeInput(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new ApiError(400, "Request body must be a JSON object.");
  }
  return {
    title: validateTitle(input.title),
    project: validateProject(input.project),
    description: validateDescription(input.description),
    html: validateHtml(input.html),
    visibility: validateVisibility(input.visibility, { allowDefault: true }),
    expiresAt: validateExpiresAt(input.expiresAt ?? input.expires_at),
    idempotencyKey: validateIdempotencyKey(input.idempotencyKey ?? input.idempotency_key)
  };
}

// Partial update validation. undefined = leave unchanged; expiresAt: null clears
// the expiration. At least one recognized field must be present.
export function validatePrototypePatchInput(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new ApiError(400, "Request body must be a JSON object.");
  }
  const patch = {};
  if (hasOwn(input, "title")) patch.title = validateTitle(input.title);
  if (hasOwn(input, "project")) patch.project = validateProject(input.project);
  if (hasOwn(input, "description")) patch.description = validateDescription(input.description);
  if (hasOwn(input, "html")) patch.html = validateHtml(input.html);
  if (hasOwn(input, "visibility")) patch.visibility = validateVisibility(input.visibility);
  if (hasOwn(input, "expiresAt") || hasOwn(input, "expires_at")) {
    patch.expiresAt = validateExpiresAt(input.expiresAt ?? input.expires_at);
  }
  if (Object.keys(patch).length === 0) {
    throw new ApiError(400, "Provide at least one field to update: title, project, description, html, visibility, or expiresAt.");
  }
  return patch;
}

export function validateTokenInput(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new ApiError(400, "Request body must be a JSON object.");
  }
  const label = typeof input.label === "string" ? input.label.trim() : "";
  if (!label || label.length > LIMITS.MAX_TOKEN_LABEL) {
    throw new ApiError(400, `Token label is required and must be ${LIMITS.MAX_TOKEN_LABEL} characters or fewer.`);
  }
  let expiresAt = null;
  if (input.expiresAt !== undefined && input.expiresAt !== null && input.expiresAt !== "") {
    expiresAt = validateExpiresAt(input.expiresAt);
  }
  return { label, expiresAt };
}
