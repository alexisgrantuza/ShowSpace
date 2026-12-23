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
