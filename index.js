#!/usr/bin/env node
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { Smtping } from '@smtping/sdk';
import { SYNC_TOOLS, runSyncTool } from './sync.js';

const VERSION = '1.3.0';
const MAX_ROWS = 1000;
const WAIT_SECONDS = 120;

if (process.argv.includes('--check')) {
  console.log(`smtping-mcp ${VERSION} ok`);
  process.exit(0);
}
if (process.argv.includes('--version') || process.argv.includes('-v')) {
  console.log(VERSION);
  process.exit(0);
}

let client;
function api() {
  if (!client) {
    if (!process.env.SMTPING_API_KEY) {
      throw new Error('SMTPING_API_KEY is not set. Create a key at https://app.smtping.com and add it to the "env" block of your MCP config.');
    }
    client = new Smtping({ apiKey: process.env.SMTPING_API_KEY, userAgent: `smtping-mcp/${VERSION}` });
  }
  return client;
}

const text = (data) => ({ content: [{ type: 'text', text: typeof data === 'string' ? data : JSON.stringify(data, null, 2) }] });
const fail = (e) => ({ isError: true, content: [{ type: 'text', text: `SMTPing error${e.status ? ` (HTTP ${e.status})` : ''}: ${e.message}` }] });

// Catch-all facts: only what the API sent. Absent or null means not known, so the key is left out.
const ROW_FACTS = ['catchAllDomain', 'catchAllResolved'];
const JOB_FACTS = ['catchAllResolvedValid', 'catchAllResolvedInvalid'];
const known = (o, keys) => Object.fromEntries(keys.filter((k) => o?.[k] != null).map((k) => [k, o[k]]));

function summarize(rows) {
  const counts = { safe: 0, avoid: 0, judgement: 0 };
  const byStatus = {};
  for (const r of rows) {
    if (counts[r.band] != null) counts[r.band]++;
    byStatus[r.status] = (byStatus[r.status] || 0) + 1;
  }
  const compact = rows.slice(0, MAX_ROWS).map((r) => ({ email: r.email, status: r.status, band: r.band, ...known(r, ROW_FACTS) }));
  return {
    total: rows.length,
    bands: counts,
    statuses: byStatus,
    results: compact,
    ...(rows.length > MAX_ROWS ? { note: `Only the first ${MAX_ROWS} rows are shown. Use the SMTPing dashboard or the smtping CLI to export the full CSV.` } : {}),
  };
}


// Progress of one job in the tool's snake_case shape. The counts are what the API says, never a guess.
function progressOf(j) {
  const out = {
    job_id: j.jobId,
    status: j.status,
    progress: j.progress ?? null,
    processed_emails: j.processedEmails ?? 0,
    total_emails: j.totalEmails ?? null,
    remaining_emails: j.remainingEmails ?? null,
    queue_position: j.queuePosition ?? null,
    source: j.source ?? null,
    file_name: j.fileName ?? null,
    created_at: j.createdAt ?? null,
    started_at: j.startedAt ?? null,
    finished_at: j.finishedAt ?? null,
    error_message: j.errorMessage ?? null,
    cancelled: j.cancelled ?? false,
  };
  if (j.summary && j.status === 'Processing') out.counts_so_far = j.summary;
  return out;
}

const JOB_FILTERS = ['running', 'preparing', 'succeeded', 'failed'];

// GET /verify/bulk through the client's own request (works with any @smtping/sdk 1.x).
async function listJobs(smtping, { status, page = 1, page_size = 20 } = {}) {
  const q = new URLSearchParams();
  if (status) q.set('status', status === 'queued' ? 'preparing' : status); // queued: the old name
  q.set('page', String(page));
  q.set('pageSize', String(page_size));
  const r = await smtping.request('GET', `/verify/bulk?${q}`);
  const jobs = (r && r.items) || [];
  return {
    page: r?.page ?? page,
    total_pages: r?.totalPages ?? 1,
    total_count: r?.totalCount ?? jobs.length,
    jobs: jobs.map(progressOf),
    ...(r?.totalPages > (r?.page ?? page) ? { next: `More jobs: call list_bulk_jobs with page ${(r?.page ?? page) + 1}.` } : {}),
  };
}

const server = new McpServer({ name: 'smtping', version: VERSION });

server.registerTool(
  'verify_email',
  {
    title: 'Verify an email address',
    description: 'Verifies one email address with SMTPing. Returns a status (valid, invalid, catchall, spamtrap, disposable, risky, risky_legacy, etc.) and a band: safe (send), avoid (remove) or judgement (your call). Status catchall: the domain accepts every address and this one could not be confirmed. Status risky: the address was checked, but nothing proves that the mailbox exists or not. Status unknown: it could not be checked this time, and is free. catchAllDomain (yes, no or unknown) tells whether the domain accepts every address; catchAllResolved is true when it does and the address still got a clear verdict, valid or invalid. When they are missing, they are not known. Costs 1 credit.',
    inputSchema: { email: z.string().describe('The email address to verify') },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  async ({ email }) => {
    try { return text(await api().verify(email)); } catch (e) { return fail(e); }
  },
);

server.registerTool(
  'verify_list',
  {
    title: 'Verify a list of email addresses',
    description: `Verifies a list of addresses as one SMTPing bulk job (deduplicated, up to 100,000). Waits up to ${WAIT_SECONDS} seconds; if the job is still running, returns a job_id to pass to get_bulk_job later. Costs 1 credit per unique address.`,
    inputSchema: {
      emails: z.array(z.string()).min(1).describe('Email addresses to verify'),
      wait_seconds: z.number().int().min(0).max(600).optional().describe(`How long to wait for results. Default ${WAIT_SECONDS}. Use 0 to only start the job.`),
    },
    annotations: { readOnlyHint: false, openWorldHint: true },
  },
  async ({ emails, wait_seconds }) => {
    try {
      const smtping = api();
      if (emails.length <= 10) return text(summarize(await smtping.verifyMany(emails)));
      const job = await smtping.bulk.create(emails);
      const wait = (wait_seconds ?? WAIT_SECONDS) * 1000;
      if (!wait) return text({ job_id: job.jobId, status: job.status, total: job.totalEmails, next: 'Call get_bulk_job with this job_id. If it is lost, list_bulk_jobs finds it.' });
      try {
        const rows = await smtping.bulk.wait(job.jobId, { timeout: wait, interval: 3000 });
        return text({ job_id: job.jobId, ...summarize(rows) });
      } catch (e) {
        if (e.name === 'TimeoutError') return text({ job_id: job.jobId, status: 'Processing', total: job.totalEmails, next: 'Still running. Call get_bulk_job with this job_id in a minute.' });
        throw e;
      }
    } catch (e) { return fail(e); }
  },
);

server.registerTool(
  'get_bulk_job',
  {
    title: 'Get a bulk job',
    description: 'Answers "how far along is my list?" for one SMTPing bulk job: status, processed_emails, total_emails and remaining_emails (and queue_position while it is Preparing), plus counts_so_far while it runs (there, risky is the total of everything not valid, invalid or unknown; riskyBreakdown.riskyVerdict is the risky status alone and is already in that total). Once it has succeeded, returns the results, with catchAllResolvedValid and catchAllResolvedInvalid when known: addresses on catch-all domains that still got a clear verdict, already included in valid and invalid. Free. No job_id? Call list_bulk_jobs first.',
    inputSchema: { job_id: z.string().describe('The job_id returned by verify_list or list_bulk_jobs') },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  async ({ job_id }) => {
    try {
      const smtping = api();
      const st = await smtping.bulk.get(job_id);
      if (st.status !== 'Succeeded') return text(progressOf({ jobId: job_id, ...st }));
      return text({ job_id, status: st.status, total_emails: st.totalEmails ?? null, remaining_emails: 0, ...known(st.summary, JOB_FACTS), ...summarize(await smtping.bulk.results(job_id)) });
    } catch (e) { return fail(e); }
  },
);

server.registerTool(
  'list_bulk_jobs',
  {
    title: 'List bulk jobs',
    description: 'Lists the SMTPing bulk jobs of this account, newest first, from every source: dashboard uploads, the API, this MCP server and the integrations (n8n and others). Use it to answer "how far along is my list?" or "what is running?" when you have no job_id, for example in a new conversation. Each job has status, processed_emails, total_emails, remaining_emails, queue_position, source and file_name. Status is Preparing (waiting to start), Paused, Processing, Succeeded or Failed. Filter with status running, preparing, succeeded or failed. Free. Call get_bulk_job with a job_id for the counts so far or the results.',
    inputSchema: {
      status: z.enum([...JOB_FILTERS, 'queued']).optional().describe('Only jobs in this state. Omit for every job.'),
      page: z.number().int().min(1).optional().describe('Page number, from 1. Default 1.'),
      page_size: z.number().int().min(1).max(100).optional().describe('Jobs per page, 1-100. Default 20.'),
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  async ({ status, page, page_size }) => {
    try { return text(await listJobs(api(), { status, page, page_size })); } catch (e) { return fail(e); }
  },
);

server.registerTool(
  'cancel_bulk_job',
  {
    title: 'Cancel a bulk job',
    description: 'Cancels one SMTPing bulk job. What is spent stays spent: a job that has not started is closed at once with no charge; a running job stops at its next stop point, the addresses already checked are delivered and charged, the others come back as unknown (not checked) and are free. Ask the user before calling it. Calling it twice is harmless. A finished job cannot be cancelled. No job_id? Call list_bulk_jobs first.',
    inputSchema: { job_id: z.string().describe('The job_id returned by verify_list or list_bulk_jobs') },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
  },
  async ({ job_id }) => {
    try {
      const r = await api().request('POST', `/verify/bulk/${encodeURIComponent(job_id)}/cancel`);
      return text({
        job_id,
        status: r?.status ?? null,
        cancelled: r?.cancelled ?? true,
        message: r?.message ?? null,
        next: r?.status === 'Failed' ? 'Closed before any check. Nothing was charged.' : 'Call get_bulk_job with this job_id: once Succeeded it returns the addresses checked.',
      });
    } catch (e) { return fail(e); }
  },
);

server.registerTool(
  'check_threat',
  {
    title: 'Check a threat list',
    description: 'Looks up one address in a single SMTPing threat list: spamtrap, disposable, spambot or complainer.',
    inputSchema: {
      list: z.enum(['spamtrap', 'disposable', 'spambot', 'complainer']).describe('Which list to check'),
      email: z.string().describe('The email address to check'),
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  async ({ list, email }) => {
    try { return text(await api().check(list, email)); } catch (e) { return fail(e); }
  },
);

server.registerTool(
  'verify_offline',
  {
    title: 'Offline pre-send check',
    description: 'Checks one address using only SMTPing data, without contacting the mail server: syntax, MX, the spamtrap, complainer, blacklisted, spambot, disposable, typo and role lists, then the verdict of an earlier full verification of the same address. Returns status reject with reasons, a recorded verdict with verifiedAt (source history), or unknown. Needs 1 available credit; charges 1 only for a reject or a history verdict, unknown is free.',
    inputSchema: { email: z.string().describe('The email address to check') },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  async ({ email }) => {
    try {
      const e = String(email || '').trim();
      if (!e) return fail({ message: 'Email is required.' });
      return text(await api().request('POST', '/verify/offline', { email: e }));
    } catch (e) { return fail(e); }
  },
);

server.registerTool(
  'check_catchall',
  {
    title: 'Check whether a domain is catch-all',
    description: 'Tells whether a domain accepts mail for every address (result catchall, not_catchall or unknown), detected the same way as a full verification. Pass a domain, or an email address and only its domain is checked. Costs 1 credit; answers are cached per domain for 7 days (1 hour for unknown) and a cached answer is free. Unknown is never charged.',
    inputSchema: {
      domain: z.string().optional().describe('The domain to check, e.g. example.com'),
      email: z.string().optional().describe('An email address whose domain should be checked. Ignored when domain is set.'),
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  async ({ domain, email }) => {
    try {
      const d = String(domain || '').trim();
      const e = String(email || '').trim();
      if (!d && !e) return fail({ message: 'Pass a domain or an email address.' });
      return text(await api().request('POST', '/checks/catchall', d ? { domain: d } : { email: e }));
    } catch (e) { return fail(e); }
  },
);

server.registerTool(
  'get_credits',
  {
    title: 'Get remaining credits',
    description: 'Returns the remaining SMTPing credit balance and plan. Free.',
    inputSchema: {},
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  async () => {
    try { return text(await api().credits()); } catch (e) { return fail(e); }
  },
);

// The same tools as the hosted server, declared once in sync.js.
const zodOf = (p, required) => {
  let t = p.enum ? z.enum(p.enum) : p.type === 'integer' ? z.number().int().min(p.minimum) : p.type === 'boolean' ? z.boolean() : p.pattern ? z.string().regex(new RegExp(p.pattern)) : z.string();
  if (!required) t = t.optional();
  return p.description ? t.describe(p.description) : t;
};
for (const { name, title, description, inputSchema, annotations } of SYNC_TOOLS) {
  const shape = Object.fromEntries(Object.entries(inputSchema.properties).map(([k, p]) => [k, zodOf(p, inputSchema.required.includes(k))]));
  server.registerTool(name, { title, description, inputSchema: shape, annotations }, async (a) => {
    try { const s = api(); return text(await runSyncTool(name, a, (...r) => s.request(...r))); } catch (e) { return fail(e); }
  });
}

await server.connect(new StdioServerTransport());
