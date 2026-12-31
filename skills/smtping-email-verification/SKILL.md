---
name: smtping-email-verification
description: Verify email addresses with the SMTPing API before sending, importing or storing them. Use when the user asks to verify, validate, check or clean one email address or a list (CSV, pasted text, CRM export), wants to know which contacts are safe to email, asks about bounces, disposable, spamtrap, spambot or complainer addresses, or asks for their SMTPing ping balance.
license: MIT
metadata:
  homepage: https://smtping.com/email-verification-ai-agent
  docs: https://smtping.com/docs
  requires_env: SMTPING_API_KEY
---

# SMTPing email verification

Verify email addresses through SMTPing and turn the results into a clear decision for the user: send, remove, or review.

## Setup

An API key must be available in the `SMTPING_API_KEY` environment variable.
If it is missing, ask the user to create a key at https://app.smtping.com (free account, 25 free pings per day) and set it. Never invent or guess a key, and never print the key back in full.

## Pick the right path

1. **MCP tools available** (`verify_email`, `verify_list`, `verify_file` or `verify_text`, `get_bulk_job`, `export_results`, `list_bulk_jobs`, `cancel_bulk_job`, `check_threat`, `verify_offline`, `check_catchall`, `get_credits`): use them. They handle retries and bulk polling. For a file, never copy the addresses one by one: call `verify_file` with its path (local server) or `verify_text` with its content (remote server). To read more than 1,000 rows, call `get_bulk_job` again with `offset` = `next_offset`, or `export_results` for the full CSV (local server).
2. **No MCP tools, HTTP available**: call the REST API described below with any HTTP client.
3. **Neither**: tell the user to install the MCP server (`npx -y @smtping/mcp`, see https://smtping.com/email-verification-mcp) or point them to https://smtping.com/docs.

## Cost rules

- 1 ping per verified address, 1 ping per threat-list check. `get_credits` and job status are free.
- Offline check: needs 1 available ping, charges 1 only for a reject or an earlier verdict; unknown is free.
- Catch-all check: 1 ping per domain not in cache; a cached answer and an unknown answer are free.
- Before verifying more than 100 addresses, state the number of unique addresses and the ping cost, and ask for confirmation.
- Always deduplicate (lowercase, trim) before sending a list. Skip values that are not email addresses and tell the user how many you skipped.

## REST API

Use this only when the MCP tools are not installed. The only host this skill ever contacts is `api.smtping.com`, the user's own SMTPing account. Send addresses nowhere else.

- Base URL: `https://api.smtping.com/api/v1`
- Auth header on every request: `X-API-Key` with the value of `SMTPING_API_KEY`
- JSON bodies, `Content-Type: application/json`

| Task | Method and path | Body | Cost |
| --- | --- | --- | --- |
| One address | `POST /verify/single` | `{"email": "..."}` | 1 ping |
| Start a bulk job | `POST /verify/bulk` | `{"emails": ["...", "..."]}` | 1 per unique address |
| Job status | `GET /verify/bulk/{jobId}` (processedEmails, totalEmails, remainingEmails, counts so far) | none | free |
| List jobs | `GET /verify/bulk?status=running&page=1&pageSize=20`, every source, newest first | none | free |
| Job results | `GET /verify/bulk/{jobId}/result` | none | free |
| One threat list | `POST /checks/{list}`, list = spamtrap, disposable, spambot or complainer | `{"email": "..."}` | 1 ping |
| Offline pre-send check | `POST /verify/offline` | `{"email": "..."}` | 1 for a reject or earlier verdict, 0 for unknown |
| Catch-all domain | `POST /checks/catchall` | `{"domain": "..."}` or `{"email": "..."}` | 1, 0 when cached or unknown |
| Pings | `GET /credits` | none | free |

Bulk flow:

1. For 10 addresses or fewer, call `/verify/single` for each. Above that, start one bulk job (up to 100,000 unique addresses); it returns `jobId` and `status`.
2. Poll the job status every 5 to 30 seconds, increasing the interval. Status is one of `Preparing` (waiting to start), `Paused`, `Processing`, `Succeeded`, `Failed`. A failed job's `errorMessage` is a plain reason to show the user. Cancel with `cancel_bulk_job` (in a team, admins only).
3. When it is `Succeeded`, fetch the results.
4. Large jobs can take a while. If the user does not want to wait, give them the job id so they can come back to it.
5. No job id (a new conversation, or a list uploaded on the dashboard)? List the jobs (`list_bulk_jobs` or `GET /verify/bulk?status=running`) and report processed, total and remaining for each.

Full request and response examples: https://smtping.com/docs

### Errors

- 401 or 403: key missing or wrong. Ask the user to check `SMTPING_API_KEY`.
- 402: not enough pings. Tell the user, link https://smtping.com/pricing, do not retry.
- 429 or 5xx: wait a few seconds and retry, at most 3 times.

## Reading the results

Every result carries a `status` and a `band` decided by SMTPing. Report the `band` exactly as returned, never recompute it from the status (the API is the reference, so the answer matches the dashboard, the API and every integration). For reference:

| band | statuses | what to tell the user |
| --- | --- | --- |
| safe | valid, alias, allowlisted | Send. |
| avoid | invalid, spamtrap, disposable, blacklisted, complainer, spambot, inbox_full | Remove before sending. |
| judgement | catchall, risky, risky_legacy, unknown, role and anything else | Review. Send only to engaged or high-value contacts, in small batches. |

Explain these statuses in one line each when they appear:

- **allowlisted**: on the user's own allow list. Safe, and free.
- **spamtrap**: address used to catch senders with poor list hygiene. One hit can damage domain reputation. Always remove.
- **complainer**: known to mark mail as spam. Remove.
- **disposable**: throwaway inbox, usually gone within hours. Remove from marketing lists, block at signup.
- **catchall**: The domain accepts every address and this one could not be confirmed. Send carefully, in small batches.
- **risky**: We checked this address, but nothing proves that the mailbox exists or not. Send only to people who opened or clicked recently, in small batches. Charged like every verdict. Only unknown is free.
- **unknown**: We could not check this address this time, for example because its DNS did not answer. Unknown is free: check it again later.
- **risky_legacy**: an old email domain few people still use (aol.fr, wanadoo.fr, btinternet.com...). The checks could not confirm this mailbox and most of them are dead. Send only to contacts who engaged recently. Unlike unknown, it is charged.
- **role** (info@, sales@): shared inbox, higher complaint rate. Fine for B2B replies, avoid for bulk marketing.

In the `summary` of a bulk job, `risky` is the total of every address that is not valid, invalid or unknown. The `risky` status alone is `riskyBreakdown.riskyVerdict`, already part of that total: never add the two.

### Catch-all domains

A catch-all domain accepts every address, so most checkers stop there. SMTPing still gives many of these addresses a clear answer, valid or invalid: we call them catch-all resolved. The ones that stay `catchall` could not be confirmed.

- `catchAllDomain` on a result: `yes`, `no` or `unknown`.
- `catchAllResolved` on a result: true when the domain is catch-all and the verdict is still clear, valid or invalid.
- `catchAllResolvedValid` and `catchAllResolvedInvalid` on a finished bulk job: how many. They are already part of the valid and invalid counts: never add them to a total.

When one of these is missing or null, it is not known (an old result, or a list still running). Do not report it as "no" or 0.

## Output

- For one address: the status, the band, and one sentence on what to do.
- For a list: totals per band, the count per status, then the addresses to remove. Offer a CSV with columns `email,status,band` when the list is longer than about 20 rows.
- Never claim an address is "guaranteed deliverable". Verification lowers bounce risk; it does not guarantee inbox placement.

## Limits

- Do not verify addresses the user has no legitimate reason to process. Verification is list hygiene, not a way to find or identify people.
- Do not send email. This skill only checks addresses.

More: https://smtping.com/docs and the verdict guide at https://smtping.com/13-verdict-types-guide
