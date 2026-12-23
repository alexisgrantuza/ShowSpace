import { ApiError, OAuthError } from "./errors.mjs";
import { sendJson } from "./api-response.mjs";

function cleanDetails(details) {
  const output = {};
  for (const [key, value] of Object.entries(details || {})) {
    if (value === undefined || value === null || value === "") continue;
    if (typeof value === "string") output[key] = value.slice(0, 500);
    else if (typeof value === "number" || typeof value === "boolean") output[key] = value;
  }
  return output;
}

// Structured single-line JSON logs. Never pass request headers, bodies, tokens,
// or HTML into details: this logger is intentionally narrow.
export function logEvent(level, scope, details = {}) {
  try {
    console.error(JSON.stringify({
      time: new Date().toISOString(),
      level,
      scope,
      ...cleanDetails(details)
    }));
  } catch {
    // Logging must never break the request.
  }
}

export function logError(scope, error, details = {}) {
  logEvent(error instanceof ApiError && error.status < 500 ? "warn" : "error", scope, {
    ...details,
    status: typeof error?.status === "number" ? error.status : 500,
    code: error?.code,
    message: error instanceof Error ? error.message : String(error)
  });
}

function pathOnly(request) {
  return String(request?.url || "").split("?")[0] || "";
}

export function sendApiError(response, error, scope, request) {
  const status = Number.isInteger(error?.status) && error.status >= 400 && error.status <= 599 ? error.status : 500;
  logError(scope, error, {
    method: request?.method,
    path: pathOnly(request)
  });
  if (error?.headers && typeof error.headers === "object") {
    for (const [name, value] of Object.entries(error.headers)) response.setHeader(name, String(value));
  }
  if (error?.retryAfter) response.setHeader("retry-after", String(error.retryAfter));
  if (error instanceof OAuthError) {
    sendJson(response, status, {
      error: error.error,
      error_description: error.errorDescription
    });
    return;
  }
  const message = error instanceof ApiError
    ? error.message
    : status >= 500
      ? "ShowSpace could not complete the request."
      : (error instanceof Error ? error.message : "ShowSpace could not complete the request.");
  sendJson(response, status, { error: message, ...(error?.code ? { code: error.code } : {}) });
}
