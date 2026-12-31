#!/usr/bin/env node
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { Smtping } from '@smtping/sdk';
import { readEmailFile, newCsvPath, writeResults } from './files.js';

const VERSION = '1.4.1';
const MAX_ROWS = 1000;
const WAIT_SECONDS = 120;
const FILE_ROWS = 100; // rows shown right after a file; the rest through get_bulk_job or export_results
const FILE_WAIT_SECONDS = 45; // many clients stop waiting for a tool after 60 s

if (process.argv.includes('--check')) {
  console.log(`smtping-mcp ${VERSION} ok`);
  process.exit(0);
}
if (process.argv.includes('--version') || process.argv.includes('-v')) {
  console.log(VERSION);
  process.exit(0);
}

let client;
function api(options) {
  if (!client || options) {
    if (!process.env.SMTPING_API_KEY) {
      throw new Error('SMTPING_API_KEY is not set. Create a key at https://app.smtping.com and add it to the "env" block of your MCP config.');
    }
    const made = new Smtping({ apiKey: process.env.SMTPING_API_KEY, userAgent: `smtping-mcp/${VERSION}`, ...options });
    if (options) return made;
    client = made;
  }
  return client;
}

const text = (data) => ({ content: [{ type: 'text', text: typeof data === 'string' ? data : JSON.stringify(data, null, 2) }] });
const fail = (e) => ({ isError: true, content: [{ type: 'text', text: `SMTPing error${e.status ? ` (HTTP ${e.status})` : ''}: ${e.message}` }] });

// Catch-all facts: only what the API sent. Absent or null means not known, so the key is left out.
const ROW_FACTS = ['catchAllDomain', 'catchAllResolved'];
const JOB_FACTS = ['catchAllResolvedValid', 'catchAllResolvedInvalid'];
const known = (o, keys) => Object.fromEntries(keys.filter((k) => o?.[k] != null).map((k) => [k, o[k]]));

// One page of rows. The totals always cover the whole list; band filters the rows only.
function summarize(rows, { offset = 0, limit = MAX_ROWS, band } = {}) {
  const bands = { safe: 0, avoid: 0, judgement: 0 };
  const statuses = {};
  for (const r of rows) {
    if (bands[r.band] != null) bands[r.band]++;
    statuses[r.status] = (statuses[r.status] || 0) + 1;
  }
  const match = band ? rows.filter((r) => r.band === band) : rows;
  const end = offset + limit;
  const next = end < match.length ? end : null;
  return {
    total: rows.length,
    bands,
    statuses,
    ...(band ? { band, matching: match.length } : {}),
    offset,
    next_offset: next,
    results: match.slice(offset, end).map((r) => ({ email: r.email, status: r.status, band: r.band, ...known(r, ROW_FACTS) })),
    ...(next != null ? { note: `Rows ${offset + 1} to ${end} of ${match.length}. For the next ones, call get_bulk_job with this job_id${band ? `, band ${band}` : ''} and offset ${next}. export_results writes them all to a CSV file.` } : {}),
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

// One try only: after a lost answer, a second one could start, and charge, the same list twice.
async function createList(emails) {
  try {
    return await api({ maxRetries: 0 }).bulk.create(emails);
  } catch (e) {
    if ((!e.status || e.status >= 500) && e.name !== 'ValidationError') e.message += '. The list may have started: call list_bulk_jobs before trying again.';
    throw e;
  }
}

const server = new McpServer({ name: 'smtping', version: VERSION });

server.registerTool(
  'verify_email',
  {
    title: 'Verify an email address',
    description: 'Verifies one email address with SMTPing. Returns a status (valid, invalid, catchall, spamtrap, disposable, risky, risky_legacy, etc.) and a band: safe (send), avoid (remove) or judgement (your call). Status catchall: the domain accepts every address and this one could not be confirmed. Status risky: the address was checked, but nothing proves that the mailbox exists or not. Status unknown: it could not be checked this time, and is free. Status allowlisted: the address is on your own allow list; band safe, free. catchAllDomain (yes, no or unknown) tells whether the domain accepts every address; catchAllResolved is true when it does and the address still got a clear verdict, valid or invalid. When they are missing, they are not known. Costs 1 ping.',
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
    description: `Verifies a list of addresses as one SMTPing bulk job (deduplicated, up to 100,000). Waits up to ${WAIT_SECONDS} seconds; if the job is still running, returns a job_id to pass to get_bulk_job later. Costs 1 ping per unique address.`,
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
      const job = await createList(emails);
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
  'verify_file',
  {
    title: 'Verify a file of email addresses',
    description: `Verifies every email address of a local .csv or .txt file as one SMTPing bulk job, without reading the file into the conversation. Use it instead of verify_list whenever the addresses are in a file. Any layout works: all columns are read, duplicates are removed, up to 100,000 addresses. Returns total_emails and duplicates_removed. Waits up to ${FILE_WAIT_SECONDS} seconds; when the job is finished, returns the totals and the first ${FILE_ROWS} rows, otherwise a job_id for get_bulk_job. export_results then writes every row to a CSV file. Costs 1 ping per unique address; unknown and allowlisted are free. A missing file, an empty file or a file with no address costs nothing.`,
    inputSchema: {
      path: z.string().describe('Full path of the .csv or .txt file on this computer'),
      wait_seconds: z.number().int().min(0).max(600).optional().describe(`How long to wait for results. Default ${FILE_WAIT_SECONDS}. Use 0 to only start the job.`),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
  },
  async ({ path, wait_seconds }) => {
    try {
      const { file, emails, found } = readEmailFile(path);
      const smtping = api();
      const job = await createList(emails);
      const started = { job_id: job.jobId, file, total_emails: job.totalEmails, duplicates_removed: found - emails.length };
      const wait = (wait_seconds ?? FILE_WAIT_SECONDS) * 1000;
      if (wait) {
        try {
          const rows = await smtping.bulk.wait(job.jobId, { timeout: wait, interval: 3000 });
          return text({ ...started, status: 'Succeeded', ...summarize(rows, { limit: FILE_ROWS }) });
        } catch (e) {
          if (e.name === 'JobFailedError') throw e; // anything else: the job goes on, keep its job_id
        }
      }
      return text({ ...started, status: wait ? 'Processing' : job.status, next: 'Call get_bulk_job with this job_id in a minute, then export_results for the full CSV. Do not send the file again. If the job_id is lost, list_bulk_jobs finds it.' });
    } catch (e) { return fail(e); }
  },
);

server.registerTool(
  'export_results',
  {
    title: 'Export the results to a CSV file',
    description: 'Writes every result of one finished SMTPing bulk job to a new CSV file on this computer, one row per address with its status and band, whatever the size of the list. Never overwrites a file. Free. No job_id? Call list_bulk_jobs first.',
    inputSchema: {
      job_id: z.string().describe('The job_id returned by verify_file, verify_list or list_bulk_jobs'),
      path: z.string().describe('Full path of the .csv file to create. It must not exist yet.'),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
  },
  async ({ job_id, path }) => {
    try {
      const file = newCsvPath(path);
      const smtping = api();
      const st = await smtping.bulk.get(job_id);
      if (st.status !== 'Succeeded') throw new Error(`This job is not finished: ${st.status}, ${st.processedEmails ?? 0} of ${st.totalEmails ?? '?'} addresses. No file was written.`);
      const rows = await smtping.bulk.results(job_id);
      writeResults(file, rows);
      const { total, bands, statuses } = summarize(rows, { limit: 1 });
      return text({ job_id, file, rows_written: total, bands, statuses });
    } catch (e) { return fail(e); }
  },
);

server.registerTool(
  'get_bulk_job',
  {
    title: 'Get a bulk job',
    description: 'Answers "how far along is my list?" for one SMTPing bulk job: status, processed_emails, total_emails and remaining_emails (and queue_position while it is Preparing), plus counts_so_far while it runs (there, risky is the total of everything not valid, invalid or unknown; riskyBreakdown.riskyVerdict is the risky status alone and is already in that total). Once it has succeeded, returns the results, up to 1000 rows per call: while next_offset is not null, call again with offset = next_offset to read the rest. band returns only the safe, avoid or judgement rows; the totals still cover the whole list. Comes with catchAllResolvedValid and catchAllResolvedInvalid when known: addresses on catch-all domains that still got a clear verdict, already included in valid and invalid. Free. No job_id? Call list_bulk_jobs first.',
    inputSchema: {
      job_id: z.string().describe('The job_id returned by verify_file, verify_list or list_bulk_jobs'),
      offset: z.number().int().min(0).optional().describe('First row to return, from 0. Default 0. Pass the next_offset of the previous call.'),
      limit: z.number().int().min(1).max(MAX_ROWS).optional().describe(`Rows to return, 1-${MAX_ROWS}. Default ${MAX_ROWS}.`),
      band: z.enum(['safe', 'avoid', 'judgement']).optional().describe('Only the rows of this band. Omit for every row.'),
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  async ({ job_id, offset, limit, band }) => {
    try {
      const smtping = api();
      const st = await smtping.bulk.get(job_id);
      if (st.status !== 'Succeeded') return text(progressOf({ jobId: job_id, ...st }));
      return text({ job_id, status: st.status, total_emails: st.totalEmails ?? null, remaining_emails: 0, ...known(st.summary, JOB_FACTS), ...summarize(await smtping.bulk.results(job_id), { offset, limit, band }) });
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
    description: 'Checks one address using only SMTPing data, without contacting the mail server: syntax, MX, the spamtrap, complainer, blacklisted, spambot, disposable, typo and role lists, then the verdict of an earlier full verification of the same address. Returns status reject with reasons, a recorded verdict with verifiedAt (source history), or unknown. Needs 1 available ping; charges 1 only for a reject or a history verdict, unknown is free.',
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
    description: 'Tells whether a domain accepts mail for every address (result catchall, not_catchall or unknown), detected the same way as a full verification. Pass a domain, or an email address and only its domain is checked. Costs 1 ping; answers are cached per domain for 7 days (1 hour for unknown) and a cached answer is free. Unknown is never charged.',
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
    title: 'Get remaining pings',
    description: 'Returns the remaining SMTPing ping balance and plan. Free.',
    inputSchema: {},
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  async () => {
    try { return text(await api().credits()); } catch (e) { return fail(e); }
  },
);

await server.connect(new StdioServerTransport());
