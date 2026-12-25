import { stdin, stdout } from "node:process";

const MIN_PASSWORD_LENGTH = 8;

function usage() {
  console.error("Usage: npm run set-password -- <account email>");
  console.error("Set SUPABASE_URL and SUPABASE_SECRET_KEY in this shell first.");
  console.error("The command prompts for the new password; set SHOWSPACE_NEW_PASSWORD for non-interactive use.");
}

function readSecret(prompt) {
  return new Promise((resolve, reject) => {
    if (!stdin.isTTY) {
      reject(new Error("Set SHOWSPACE_NEW_PASSWORD when running non-interactively."));
      return;
    }
    let value = "";
    stdout.write(prompt);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding("utf8");
    const finish = (error) => {
      stdin.removeListener("data", onData);
      if (stdin.isTTY) stdin.setRawMode(false);
      stdin.pause();
      stdout.write("\n");
      if (error) reject(error);
      else resolve(value);
    };
    const onData = (chunk) => {
      for (const ch of chunk) {
        if (ch === "\u0003") {
          finish(new Error("Cancelled."));
          return;
        }
        if (ch === "\r" || ch === "\n") {
          finish();
          return;
        }
        if (ch === "\u0008" || ch === "\u007f") {
          if (value.length) {
            value = value.slice(0, -1);
            stdout.write("\b \b");
          }
          continue;
        }
        if (ch >= " " && ch !== "\u007f") {
          value += ch;
          stdout.write("*");
        }
      }
    };
    stdin.on("data", onData);
  });
}

function adminHeaders(secretKey, extra = {}) {
  return {
    apikey: secretKey,
    authorization: `Bearer ${secretKey}`,
    accept: "application/json",
    ...extra
  };
}

async function findUserByEmail(supabaseUrl, secretKey, email) {
  const perPage = 1000;
  for (let page = 1; page <= 100; page += 1) {
    const response = await fetch(`${supabaseUrl}/auth/v1/admin/users?page=${page}&per_page=${perPage}`, {
      headers: adminHeaders(secretKey)
    });
    const payload = await response.json().catch(() => null);
    if (!response.ok) {
      throw new Error(
        payload?.msg || payload?.message || payload?.error_description
        || `Supabase Auth admin request failed (HTTP ${response.status}).`
      );
    }
    const users = Array.isArray(payload) ? payload : Array.isArray(payload?.users) ? payload.users : [];
    const match = users.find((user) => String(user?.email || "").toLowerCase() === email.toLowerCase());
    if (match) return match;
    if (users.length < perPage) return null;
  }
  throw new Error("Too many users to scan; reset the password from the Supabase dashboard instead.");
}

async function updatePassword(supabaseUrl, secretKey, userId, password) {
  const response = await fetch(`${supabaseUrl}/auth/v1/admin/users/${encodeURIComponent(userId)}`, {
    method: "PUT",
    headers: adminHeaders(secretKey, { "content-type": "application/json" }),
    body: JSON.stringify({ password })
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(
      payload?.msg || payload?.message || payload?.error_description
      || `Supabase Auth admin update failed (HTTP ${response.status}).`
    );
  }
  return payload;
}

async function main() {
  const email = (process.argv[2] || "").trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    usage();
    process.exit(2);
  }
  const supabaseUrl = process.env.SUPABASE_URL?.replace(/\/+$/, "");
  const secretKey = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !secretKey) {
    console.error("Set SUPABASE_URL and SUPABASE_SECRET_KEY in this shell first.");
    process.exit(2);
  }

  let password = process.env.SHOWSPACE_NEW_PASSWORD || "";
  if (!password) {
    if (!stdin.isTTY) {
      console.error("Set SHOWSPACE_NEW_PASSWORD when running non-interactively.");
      process.exit(2);
    }
    password = await readSecret(`New password for ${email}: `);
    const confirmation = await readSecret("Confirm new password: ");
    if (password !== confirmation) {
      console.error("Passwords do not match.");
      process.exit(2);
    }
  }
  if (password.length < MIN_PASSWORD_LENGTH) {
    console.error(`Use a password with at least ${MIN_PASSWORD_LENGTH} characters.`);
    process.exit(2);
  }

  try {
    const user = await findUserByEmail(supabaseUrl, secretKey, email);
    if (!user) {
      console.error(`No ShowSpace account found for ${email}.`);
      process.exit(1);
    }
    await updatePassword(supabaseUrl, secretKey, user.id, password);
    console.log(`Password updated for ${email} (user ${user.id}). No email was sent.`);
  } catch (error) {
    console.error(error?.message || "Could not update the password.");
    process.exit(1);
  }
}

main();
