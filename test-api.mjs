// A fake SMTPing API for the tests: same routes and shapes as the real one, nothing leaves this computer.
// The same file is in smtping-mcp and smtping-mcp-remote: keep both identical.
import http from 'node:http';

export async function fakeApi() {
  const jobs = new Map();
  const state = { creates: [], requests: 0, status: 'Succeeded', failCreate: 0 };
  const rowOf = (email, i) => {
    const [status, band] = [['valid', 'safe'], ['invalid', 'avoid'], ['risky', 'judgement'], ['allowlisted', 'safe']][i % 4];
    return { email, status, band, statusDescription: status === 'allowlisted' ? 'On your allow list' : '', isDisposable: false };
  };
  const server = http.createServer(async (req, res) => {
    state.requests++;
    let body = '';
    for await (const c of req) body += c;
    const send = (code, data) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); };
    if (req.headers['x-api-key'] !== 'test-key') return send(401, { error: 'bad key' });
    if (req.method === 'POST' && req.url === '/verify/bulk') {
      const { emails } = JSON.parse(body);
      state.creates.push(emails);
      if (state.failCreate) return send(state.failCreate, { error: 'refused' });
      const jobId = `job-${jobs.size + 1}`;
      jobs.set(jobId, emails);
      return send(202, { jobId, status: 'Preparing' });
    }
    if (req.method === 'POST' && req.url === '/verify/single') return send(200, rowOf(JSON.parse(body).email, 3));
    const [, id, result] = req.url.match(/^\/verify\/bulk\/([^/]+)(\/result)?$/) || [];
    if (!jobs.has(id)) return send(404, { error: 'Job not found.' });
    const emails = jobs.get(id);
    if (result) return send(200, emails.map(rowOf));
    const done = state.status === 'Succeeded';
    return send(200, { jobId: id, status: state.status, processedEmails: done ? emails.length : 7, totalEmails: emails.length, remainingEmails: done ? 0 : emails.length - 7, summary: {} });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { state, url: `http://127.0.0.1:${server.address().port}`, close: () => server.close() };
}

export const UNIQUE = 5345;
/** 5,345 different addresses plus 200 duplicates, half of those in capitals, in a CSV with quotes and other columns. */
export function bigCsv() {
  const rows = ['id,name,"Work email",note'];
  for (let i = 0; i < UNIQUE; i++) rows.push(`${i},"Doe, John ${i}",user${i}@example${i % 7}.com,ok`);
  for (let i = 0; i < 200; i++) rows.push(`x${i},"Again",${i % 2 ? `USER${i}@EXAMPLE${i % 7}.COM` : `user${i}@example${i % 7}.com`},`);
  return '\uFEFF' + rows.join('\r\n') + '\r\n';
}

export const TEXT_CASES = [
  ["o'brien@example.com", ["o'brien@example.com"]],
  ["'a@example.com','b@example.com'", ['a@example.com', 'b@example.com']],
  ['Jo <jo@example.com>; (ann@example.com), see mailto:max@example.com?subject=hi.', ['jo@example.com', 'ann@example.com', 'max@example.com']],
  ['Ann|ann@example.com|bob@example.com', ['ann@example.com', 'bob@example.com']],
  ['Write to a.b+tag@mail.example.co.uk. Thanks', ['a.b+tag@mail.example.co.uk']],
  ['[{"email":"x@example.com"},{\'email\':\'y@example.com\'}]', ['x@example.com', 'y@example.com']],
  ['jos\u00e9@ex\u00e4mple.de', ['jos\u00e9@ex\u00e4mple.de']],
  ['@handle and user@localhost and a @ b.com', []],
];
