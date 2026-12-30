// Sync: new contacts of a connected platform verified on their own. Needs an account where Sync is on.
const FREQUENCIES = ['hour', 'day', 'week', 'month'];
const id = { type: 'integer', minimum: 1 };
const syncId = { ...id, description: 'The sync id, from list_syncs' };

const tool = (name, title, description, properties, required, hints) => ({
  name, title, description,
  inputSchema: { type: 'object', properties, required, additionalProperties: false },
  annotations: { title, readOnlyHint: false, destructiveHint: false, openWorldHint: true, ...hints },
});

export const SYNC_TOOLS = [
  tool('list_syncs', 'List syncs',
    'Lists the syncs of the account: platform, list, status, next run, monthly limit, pings used this month and the last run with its results. stopReason says what to fix. Free.',
    {}, [], { readOnlyHint: true }),
  tool('list_sync_sources', 'List platforms to sync',
    'Without connection_id: the platforms connected in the SMTPing dashboard. With connection_id: the lists of that platform. A platform is connected in the dashboard only, at https://app.smtping.com/smtp/sync: never ask the user for its key. Free.',
    { connection_id: { ...id, description: 'A connection id returned by this tool' } }, [], { readOnlyHint: true }),
  tool('create_sync', 'Create a sync',
    'Creates a sync: new contacts of one list are verified on their own, 1 ping each, never twice. It goes on until paused. Ask the user for the list, the frequency and the monthly limit before calling it, and say what include_existing costs: the size of the list, once.',
    {
      connection_id: { ...id, description: 'From list_sync_sources' },
      list_id: { type: 'string', description: 'From list_sync_sources with a connection_id' },
      list_name: { type: 'string', description: 'The name of that list' },
      frequency: { type: 'string', enum: FREQUENCIES },
      time: { type: 'string', pattern: '^[0-2][0-9]:[0-5][0-9]$', description: 'HH:mm, for day, week and month. Default 06:00' },
      time_zone: { type: 'string', description: 'IANA name, such as Europe/Paris' },
      monthly_limit: { type: 'integer', minimum: 1, description: 'Most pings this sync may use in a calendar month' },
      include_existing: { type: 'boolean', description: 'Also verify the contacts already in the list. Default false' },
    },
    ['connection_id', 'list_id', 'list_name', 'frequency', 'time_zone', 'monthly_limit']),
  tool('run_sync', 'Run a sync now', 'Runs a sync now, or resumes a paused one. Only new contacts cost a ping. At most once every five minutes.', { sync_id: syncId }, ['sync_id']),
  tool('pause_sync', 'Pause a sync', 'Pauses a sync until run_sync is called. A verification already started is finished.', { sync_id: syncId }, ['sync_id'], { idempotentHint: true }),
  tool('get_sync_runs', 'Get the runs of a sync',
    'Without run_id: the runs of a sync, newest first, 25 per page. With run_id: a link to the results of that run, a CSV file, valid for five minutes. Free.',
    { sync_id: syncId, run_id: { ...id, description: 'A run whose resultsAvailable is true' }, page: { ...id, description: 'Default 1' } }, ['sync_id'], { readOnlyHint: true }),
];

const whole = (v, name) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1) throw Object.assign(new Error(`${name} must be a whole number of at least 1`), { rpc: -32602 });
  return n;
};

/** request(method, path, body): the client's own. Undefined: not a Sync tool. */
export async function runSyncTool(name, a, request) {
  switch (name) {
    case 'list_syncs': return request('GET', '/syncs');
    case 'list_sync_sources':
      return a.connection_id == null ? request('GET', '/syncs/connections') : request('GET', `/syncs/connections/${whole(a.connection_id, 'connection_id')}/lists`);
    case 'create_sync':
      return request('POST', '/syncs', {
        connectionId: whole(a.connection_id, 'connection_id'), listId: a.list_id, listName: a.list_name, includeExisting: a.include_existing === true,
        frequency: { preset: a.frequency, at: a.time, timeZone: a.time_zone }, monthlyLimit: whole(a.monthly_limit, 'monthly_limit'),
      });
    case 'run_sync': return request('POST', `/syncs/${whole(a.sync_id, 'sync_id')}/run`);
    case 'pause_sync': return request('POST', `/syncs/${whole(a.sync_id, 'sync_id')}/pause`);
    case 'get_sync_runs': {
      const runs = `/syncs/${whole(a.sync_id, 'sync_id')}/runs`;
      return a.run_id == null ? request('GET', `${runs}?page=${whole(a.page ?? 1, 'page')}`) : request('GET', `${runs}/${whole(a.run_id, 'run_id')}/results`);
    }
  }
  return undefined;
}
