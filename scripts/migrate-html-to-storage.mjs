import { createHash } from "node:crypto";
import { requestTable, uploadObject } from "../lib/supabase.mjs";

function sha256(value) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

async function fetchAll() {
  const rows = [];
  for (let offset = 0; ; offset += 1000) {
    const page = await requestTable(
      "showspace_prototypes",
      {},
      { select: "id,owner_id,html,storage_key,version", order: "created_at.asc", limit: 1000, offset }
    );
    if (!Array.isArray(page) || page.length === 0) break;
    rows.push(...page);
    if (page.length < 1000) break;
  }
  return rows;
}

async function main() {
  if (!process.env.SUPABASE_URL || !(process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY)) {
    console.error("Set SUPABASE_URL and SUPABASE_SECRET_KEY in this shell first.");
    process.exit(2);
  }
  const rows = await fetchAll();
  const legacy = rows.filter((row) => typeof row.html === "string" && row.html.length > 0 && !row.storage_key);
  if (!legacy.length) {
    console.log("No legacy inline-HTML prototypes to migrate.");
    return;
  }
  let migrated = 0;
  for (const row of legacy) {
    const version = Number(row.version) || 1;
    const key = `${row.owner_id}/${row.id}/v${version}.html`;
    const digest = sha256(row.html);
    const bytes = Buffer.byteLength(row.html, "utf8");
    await uploadObject(key, row.html, { contentType: "text/html; charset=utf-8" });
    await requestTable(
      "showspace_prototypes",
      { id: `eq.${row.id}` },
      {
        method: "PATCH",
        prefer: "return=minimal",
        body: {
          html: null,
          storage_key: key,
          content_sha256: digest,
          content_bytes: bytes,
          version
        }
      }
    );
    try {
      await requestTable(
        "showspace_prototype_versions",
        {},
        {
          method: "POST",
          prefer: "return=minimal",
          body: [{ prototype_id: row.id, owner_id: row.owner_id, version, storage_key: key, content_sha256: digest, content_bytes: bytes }]
        }
      );
    } catch {
      // A version row may already exist if the script is re-run after a partial run.
    }
    migrated += 1;
    console.log(`Migrated prototype ${row.id} to ${key}`);
  }
  console.log(`Migrated ${migrated} prototype(s) to Supabase Storage.`);
}

await main();
