export class ApiError extends Error {
  constructor(status, message, options = {}) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    if (options.code) this.code = options.code;
    if (options.retryAfter) this.retryAfter = options.retryAfter;
    if (options.headers) this.headers = options.headers;
    if (options.isConfig) this.isConfig = true;
  }
}

// OAuth-style error that serializes as { error, error_description } instead of
// ShowSpace's usual { error: message }. `code` mirrors `error` so structured
// logs and callers that inspect error.code keep working.
export class OAuthError extends ApiError {
  constructor(status, error, errorDescription, options = {}) {
    super(status, errorDescription || error, { ...options, code: options.code || error });
    this.name = "OAuthError";
    this.error = error;
    this.errorDescription = errorDescription || error;
  }
}

export function oauthError(status, error, errorDescription, options = {}) {
  return new OAuthError(status, error, errorDescription, options);
}
