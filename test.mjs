import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { extractEmails } from './emails.js';
import { fakeApi, bigCsv, UNIQUE, TEXT_CASES } from './test-api.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smtping-mcp-'));
const at = (name, content) => { const f = path.join(dir, name); if (content !== undefined) fs.writeFileSync(f, content); return f; };
let api, client;
const raw = (name, args) => client.callTool({ name, arguments: args });
const call = async (name, args) => {
  const r = await raw(name, args);
  assert.ok(!r.isError, r.content[0].text);
  return JSON.parse(r.content[0].text);
};
const refused = async (name, args, re) => {
  const r = await raw(name, args);
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, re);
};

before(async () => {
  api = await fakeApi();
  client = new Client({ name: 'test', version: '1' });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: ['index.js'], env: { ...process.env, SMTPING_API_KEY: 'test-key', SMTPING_BASE_URL: api.url } }));
});
beforeEach(() => Object.assign(api.state, { creates: [], requests: 0, status: 'Succeeded', failCreate: 0 }));
after(async () => { await client.close(); api.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('addresses are found in any text', () => {
  for (const [text, want] of TEXT_CASES) assert.deepEqual(extractEmails(text).emails, want, text);
});

test('verify_file, get_bulk_job page by page, export_results: 5,345 addresses', async () => {
  const r = await call('verify_file', { path: at('big.csv', bigCsv()) });
  assert.equal(r.total_emails, UNIQUE);
  assert.equal(r.duplicates_removed, 200);
  assert.equal(r.total, UNIQUE);
  assert.equal(r.results.length, 100);
  assert.equal(r.next_offset, 100);
  assert.equal(api.state.creates.length, 1);
  assert.equal(new Set(api.state.creates[0]).size, UNIQUE);

  const seen = [];
  let offset = 0, calls = 0;
  while (offset != null) {
    const p = await call('get_bulk_job', { job_id: r.job_id, offset });
    seen.push(...p.results.map((x) => x.email));
    offset = p.next_offset;
    calls++;
  }
  assert.equal(calls, 6);
  assert.deepEqual(seen, api.state.creates[0]);

  const out = at('out.csv');
  const e = await call('export_results', { job_id: r.job_id, path: out });
  assert.equal(e.rows_written, UNIQUE);
  const lines = fs.readFileSync(out, 'utf8').trim().split('\n');
  assert.equal(lines.length, UNIQUE + 1);
  assert.match(lines[0], /^email,status,band,/);
  assert.deepEqual(lines.slice(1).map((l) => l.split(',')[0]), seen);

  fs.writeFileSync(out, 'mine');
  await refused('export_results', { job_id: r.job_id, path: out }, /already exists/);
  assert.equal(fs.readFileSync(out, 'utf8'), 'mine');
  await refused('export_results', { job_id: r.job_id, path: at('no-folder/x.csv') }, /folder does not exist/);
});

test('get_bulk_job without the new arguments, and with band', async () => {
  const { job_id } = await call('verify_file', { path: at('big2.csv', bigCsv()), wait_seconds: 0 });
  const old = await call('get_bulk_job', { job_id });
  assert.equal(old.results.length, 1000);
  assert.equal(old.total, UNIQUE);
  assert.equal(old.next_offset, 1000);
  const avoid = await call('get_bulk_job', { job_id, band: 'avoid', offset: 1000, limit: 1000 });
  assert.equal(avoid.total, UNIQUE);
  assert.equal(avoid.matching, avoid.bands.avoid);
  assert.equal(avoid.results.length, avoid.matching - 1000);
  assert.ok(avoid.results.every((x) => x.band === 'avoid'));
  assert.equal(avoid.next_offset, null);
  assert.deepEqual((await call('get_bulk_job', { job_id, offset: 99999 })).results, []);
  assert.equal((await raw('get_bulk_job', { job_id, limit: 1001 })).isError, true);
});

test('allowlisted is safe', async () => {
  const { job_id } = await call('verify_file', { path: at('four.txt', 'a@example.com b@example.com c@example.com d@example.com') });
  const r = await call('get_bulk_job', { job_id, band: 'safe' });
  assert.deepEqual(r.bands, { safe: 2, avoid: 1, judgement: 1 });
  assert.deepEqual(r.results.map((x) => x.status), ['valid', 'allowlisted']);
  assert.equal((await call('verify_email', { email: 'd@example.com' })).band, 'safe');
});

test('a wrong file is refused before any call to the API', async () => {
  await refused('verify_file', { path: at('missing.csv') }, /File not found.*No ping/);
  await refused('verify_file', { path: at('empty.csv', '\uFEFF \r\n') }, /is empty.*No ping/);
  await refused('verify_file', { path: at('none.csv', 'name,phone\nAnn,123\n') }, /No email address found.*No ping/);
  await refused('verify_file', { path: at('list.xlsx', 'a@example.com') }, /Only \.csv and \.txt/);
  fs.mkdirSync(at('folder.csv'));
  await refused('verify_file', { path: at('folder.csv') }, /could not be read/);
  assert.equal(api.state.requests, 0);
});

test('a UTF-16 file saved by Excel', async () => {
  await call('verify_file', { path: at('utf16.txt', Buffer.from('\uFEFFname\temail\r\nAnn\tann@example.com\r\n', 'utf16le')) });
  assert.deepEqual(api.state.creates, [['ann@example.com']]);
});

test('a list is never sent twice', async () => {
  const file = at('one.csv', 'a@example.com');
  api.state.failCreate = 502;
  await refused('verify_file', { path: file }, /list_bulk_jobs before trying again/);
  api.state.failCreate = 402;
  await refused('verify_file', { path: file }, /HTTP 402/);
  assert.equal(api.state.creates.length, 2);
});

test('a running job gives its job_id, and no export', async () => {
  api.state.status = 'Processing';
  const r = await call('verify_file', { path: at('run.csv', 'a@example.com'), wait_seconds: 1 });
  assert.equal(r.status, 'Processing');
  assert.ok(r.job_id);
  const out = at('early.csv');
  await refused('export_results', { job_id: r.job_id, path: out }, /not finished/);
  assert.equal(fs.existsSync(out), false);
});

test('verify_list never sends the list twice', async () => {
  const emails = Array.from({ length: 11 }, (_, i) => `u${i}@example.com`);
  api.state.failCreate = 502;
  await refused('verify_list', { emails }, /list_bulk_jobs before trying again/);
  assert.equal(api.state.creates.length, 1);
});

test('verify_list still works', async () => {
  const small = await call('verify_list', { emails: ['a@example.com'] });
  assert.equal(small.total, 1);
  const big = await call('verify_list', { emails: Array.from({ length: 1200 }, (_, i) => `u${i}@example.com`) });
  assert.equal(big.results.length, 1000);
  assert.equal(big.next_offset, 1000);
});

test('a huge word without separators does not block the server', { timeout: 5000 }, () => {
  const start = Date.now();
  for (const s of ['a'.repeat(200000) + '@', '@' + 'a.'.repeat(100000), '@'.repeat(200000), 'a@b'.repeat(50000)]) assert.deepEqual(extractEmails(s).emails, []);
  assert.ok(Date.now() - start < 3000);
});
