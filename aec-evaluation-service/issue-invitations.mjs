#!/usr/bin/env node
// Issue single-use invitation codes for the private evaluation (operator tool; runs locally).
//
//   node issue-invitations.mjs --count 5 --days 30 --sql /private/folder/invitations.sql
//
// Prints one invitation link per participant, to be sent privately (never posted publicly).
// Writes only the SHA-256 hashes, with their expiry, to the SQL file, which the operator loads
// with `wrangler d1 execute <database> --remote --file=<file>` and then deletes. The codes
// themselves are never written to disk by this tool and are not stored by the service.
import { randomBytes, createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PAGE = "https://sohadot.com/validation/aec-engineering/";

export function issue(count, days, now = new Date()) {
  if (!Number.isSafeInteger(count) || count < 1 || count > 200) throw Error("--count must be 1 to 200");
  if (!Number.isSafeInteger(days) || days < 1 || days > 90) throw Error("--days must be 1 to 90");
  const expires = new Date(now.getTime() + days * 86400000).toISOString();
  const codes = Array.from({ length: count }, () => randomBytes(16).toString("base64url"));
  const sql = codes.map(c => `INSERT INTO aec_invitations (code_hash, expires_at) VALUES ('${createHash("sha256").update(c).digest("hex")}', '${expires}');`).join("\n") + "\n";
  return { codes, links: codes.map(c => `${PAGE}#invite=${c}`), sql, expires };
}

function insideRepo(p) {
  const real = q => { let cur = path.resolve(q); const rest = []; for (;;) { try { return path.join(fs.realpathSync(cur), ...rest); } catch { rest.unshift(path.basename(cur)); const up = path.dirname(cur); if (up === cur) return path.resolve(q); cur = up; } } };
  const rel = path.relative(real(REPO), real(p));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const arg = n => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : null; };
  try {
    const out = arg("sql");
    if (!out) throw Error("--sql <file outside the repository> is required");
    if (insideRepo(out)) throw Error("the SQL file must be written outside the repository");
    const { links, sql, expires } = issue(Number(arg("count")), Number(arg("days")));
    fs.writeFileSync(out, sql, { mode: 0o600, flag: "wx" });
    console.log(`Wrote ${links.length} invitation hash(es) to ${out} (expire ${expires}). Load it with wrangler d1 execute, then delete it.`);
    console.log("Send each link privately to one participant:");
    for (const l of links) console.log(l);
  } catch (e) { console.error(`refused: ${e.message}`); process.exit(1); }
}
