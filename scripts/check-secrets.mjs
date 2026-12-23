import { execFileSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SECRET_PATTERNS = [
  { name: "supabase-secret-key", regex: /sb_secret_[A-Za-z0-9_-]{20,}/g },
  { name: "showspace-api-token", regex: /ss_live_[A-Za-z0-9_-]{20,}/g }
];

export function findSecretMatches(text) {
  const matches = [];
  for (const pattern of SECRET_PATTERNS) {
    pattern.regex.lastIndex = 0;
    let match;
    while ((match = pattern.regex.exec(text)) !== null) {
      const line = text.slice(0, match.index).split(/\r?\n/).length;
      matches.push({ pattern: pattern.name, line });
    }
  }
  return matches.sort((left, right) => left.line - right.line);
}

function listCandidateFiles() {
  const output = execFileSync(
    "git",
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
    { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }
  );
  return output.split("\0").filter(Boolean);
}

function main() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const files = listCandidateFiles();
  const problems = [];
  for (const relative of files) {
    const full = path.join(root, relative);
    let info;
    try {
      info = statSync(full);
    } catch {
      continue;
    }
    if (!info.isFile() || info.size > 5 * 1024 * 1024) continue;
    let text;
    try {
      text = readFileSync(full, "utf8");
    } catch {
      continue;
    }
    if (text.includes("\0")) continue; // skip binary files
    for (const match of findSecretMatches(text)) {
      problems.push(`${relative}:${match.line}: possible ${match.pattern}`);
    }
  }
  if (problems.length) {
    console.error("Secret guard failed. Remove real credentials from tracked files:");
    for (const problem of problems) console.error("  " + problem);
    process.exit(1);
  }
  console.log(`Secret guard passed (${files.length} files scanned).`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
