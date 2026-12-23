// Resolves the public origin used for review links and OAuth metadata URLs.
// SHOWSPACE_PUBLIC_URL (production origin) wins; otherwise derive it from the
// incoming request's forwarded host/proto so preview deployments self-describe.
export function publicBase(request) {
  const configured = process.env.SHOWSPACE_PUBLIC_URL?.replace(/\/+$/, "");
  if (configured) return configured;
  const headers = request?.headers || {};
  const hostHeader = headers["x-forwarded-host"] || headers.host;
  const host = Array.isArray(hostHeader) ? hostHeader[0] : hostHeader;
  const protoHeader = headers["x-forwarded-proto"];
  const protocol = (Array.isArray(protoHeader) ? protoHeader[0] : protoHeader) || "https";
  return host ? `${protocol}://${host}` : "";
}
