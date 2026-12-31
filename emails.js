// Addresses out of raw text or CSV. The same file is in smtping-mcp and smtping-mcp-remote: keep both identical.
// Same result as the smtping CLI, and also right for o'brien@example.com, mailto: links and "|" separators.
const SEPARATORS = /[\s,;"<>|]+/;
const BEFORE = /(?:[^:'()[\]\\@]|(?<=[\p{L}\p{N}])'(?=[\p{L}\p{N}]))+$/u;
const AFTER = /^[\p{L}\p{N}\p{M}_-]+(?:\.[\p{L}\p{N}\p{M}_-]+)+/u;
// The longest parts an address can have. Looking no further keeps a huge word without separators fast.
const MAX_LOCAL = 64;
const MAX_DOMAIN = 255;

/** { emails: unique and lowercase, in the order found; found: how many before removing the duplicates } */
export function extractEmails(text) {
  const emails = new Set();
  let found = 0;
  for (const token of String(text ?? '').split(SEPARATORS)) {
    for (let at = token.indexOf('@'); at >= 0; at = token.indexOf('@', at + 1)) {
      const local = token.slice(Math.max(0, at - MAX_LOCAL - 1), at).match(BEFORE)?.[0].replace(/^\{+/, '');
      const domain = token.slice(at + 1, at + 2 + MAX_DOMAIN).match(AFTER)?.[0];
      if (!local || !domain || local.length > MAX_LOCAL || domain.length > MAX_DOMAIN) continue;
      found++;
      emails.add(`${local}@${domain}`.toLowerCase());
    }
  }
  return { emails: [...emails], found };
}
