import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { extractEmails } from './emails.js';

function resolve(p, extensions) {
  const raw = String(p || '').trim();
  if (!raw) throw new Error('path is required.');
  const file = path.resolve(/^~[\\/]/.test(raw) ? path.join(os.homedir(), raw.slice(2)) : raw);
  if (!extensions.includes(path.extname(file).toLowerCase())) throw new Error(`Only ${extensions.join(' and ')} files are accepted: ${file}`);
  return file;
}

function decode(buf) {
  if (buf[0] === 0xff && buf[1] === 0xfe) return buf.toString('utf16le');
  if (buf[0] === 0xfe && buf[1] === 0xff) return buf.subarray(0, buf.length & ~1).swap16().toString('utf16le');
  return buf.toString('utf8');
}

/** Throws a clear error before anything is sent, so a wrong file never costs a ping. */
export function readEmailFile(p) {
  const file = resolve(p, ['.csv', '.txt']);
  let buf;
  try {
    buf = fs.readFileSync(file);
  } catch (e) {
    if (e.code === 'ENOENT') throw new Error(`File not found: ${file}. No ping was used.`);
    throw new Error(`The file could not be read (${e.code || e.message}): ${file}. No ping was used.`);
  }
  const text = decode(buf);
  if (!text.replace(/^\uFEFF/, '').trim()) throw new Error(`The file is empty: ${file}. No ping was used.`);
  const { emails, found } = extractEmails(text);
  if (!emails.length) throw new Error(`No email address found in ${file}. No ping was used.`);
  return { file, emails, found };
}

const exists = (file) => new Error(`The file already exists and was not changed: ${file}. Choose another path.`);

/** Checked before the results are downloaded; writeResults checks again when it writes. */
export function newCsvPath(p) {
  const file = resolve(p, ['.csv']);
  if (fs.existsSync(file)) throw exists(file);
  if (!fs.existsSync(path.dirname(file))) throw new Error(`The folder does not exist: ${path.dirname(file)}`);
  return file;
}

// Same columns as the smtping CLI.
const COLUMNS = ['email', 'status', 'band', 'statusDescription', 'isDisposable', 'isFreeDomain', 'isRoleBasedDomain', 'isTypos', 'catchAllDomain', 'catchAllResolved'];
const cell = (v) => {
  const s = v == null ? '' : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function writeResults(file, rows) {
  const lines = [COLUMNS.join(','), ...rows.map((r) => COLUMNS.map((c) => cell(r[c])).join(','))];
  try {
    fs.writeFileSync(file, lines.join('\n') + '\n', { flag: 'wx' }); // wx: never overwrites
  } catch (e) {
    if (e.code === 'EEXIST') throw exists(file);
    throw new Error(`The file could not be written (${e.code || e.message}): ${file}`);
  }
}
