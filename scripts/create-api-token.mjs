import { createHash, randomBytes, randomUUID } from "node:crypto";

const ownerId = process.argv[2] || "";
const label = process.argv.slice(3).join(" ").trim() || "Codex";
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

if (!uuidPattern.test(ownerId)) {
  console.error("Usage: npm run create-token -- <Supabase auth user UUID> [token label]");
  process.exit(2);
}
if (label.length > 80) {
  console.error("Token label must be 80 characters or fewer.");
  process.exit(2);
}

const supabaseUrl = process.env.SUPABASE_URL?.replace(/\/+$/, "");
const secretKey = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!supabaseUrl || !secretKey) {
  console.error("Set SUPABASE_URL and SUPABASE_SECRET_KEY in this shell first.");
  process.exit(2);
}

const token = `ss_live_${randomBytes(32).toString("base64url")}`;
const tokenHash = createHash("sha256").update(token, "utf8").digest("hex");
const response = await fetch(`${supabaseUrl}/rest/v1/showspace_api_tokens`, {
  method: "POST",
  headers: {
    apikey: secretKey,
    "content-type": "application/json",
    prefer: "return=representation"
  },
  body: JSON.stringify([{ id: randomUUID(), owner_id: ownerId, token_hash: tokenHash, label }])
});

if (!response.ok) {
  console.error(`Supabase could not create the token (HTTP ${response.status}). Check that the migration ran and the user UUID exists.`);
  process.exit(1);
}
const [record] = await response.json();
console.log(`Token ID: ${record.id}`);
console.log("Copy this token now; ShowSpace stores only its SHA-256 hash:");
console.log(token);
