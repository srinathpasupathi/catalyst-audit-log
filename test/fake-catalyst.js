'use strict';
// A small stand-in for the Catalyst REST API, so the tests run the real @zcatalyst packages over
// real HTTP. It copies what this repo relies on: rows wrapped by table name, numbers as strings,
// unique columns, at most 300 rows and five conditions in a query. "=" ignores upper and lower case
// and a unique column does not. It knows only the queries in store.js and fails on anything else.
// It is not Catalyst: a pass here says nothing about the live service.
const http = require('node:http');

const COLUMNS = ['seq', 'event_id', 'recorded_at', 'actor_name', 'action_name', 'object_ref', 'details', 'prev_hash', 'entry_hash'];
const PROJECT = '/baas/v1/project/1';

// What the Catalyst gateway adds to a request before your function sees it.
const HEADERS = {
  'x-zc-projectid': '1', 'x-zc-project-key': 'test', 'x-zc-environment': 'Development',
  'x-zc-admin-cred-type': 'token', 'x-zc-admin-cred-token': 'fake-admin-token', 'x-zc-user-type': 'admin',
};

const COMPARE = { '=': (a, b) => (typeof b === 'string' ? a.toLowerCase() === b.toLowerCase() : a === b), '<': (a, b) => a < b, '>': (a, b) => a > b, '>=': (a, b) => a >= b };
const fail = (status, code, message = code) => { throw Object.assign(new Error(message), { status, code }); };

async function startFakeCatalyst() {
  const fake = {
    rows: [],
    unique: ['seq', 'event_id'],
    requests: [],
    // (request) => action. 'lose-answer': do it, then cut the connection. 'busy': 429. 'broken': 500.
    // Or a promise to wait for before the work is done.
    intercept: () => {},
  };
  let nextId = 900;

  const shape = (row, columns) => Object.fromEntries(columns.map((c) => [c, String(row[c])]));

  function zcql(query) {
    const m = /^SELECT ([\w, ]+) FROM AuditEvents (?:WHERE (.+?) )?(?:ORDER BY seq (ASC|DESC) )?LIMIT (\d+)$/.exec(query);
    if (!m) fail(400, 'ZCQL QUERY ERROR', `unexpected ZCQL: ${query}`);
    const [, columns, where, order, limit] = m;
    if (Number(limit) > 300) fail(400, 'ZCQL QUERY ERROR', 'ZCQL CANNOT HAVE MORE THAN 300 ROWS in LIMIT');
    const conditions = (where ? where.split(' AND ') : []).map((condition) => {
      const [, column, operator, value] = /^(\w+) (=|<|>|>=) ('[^']*'|\d+)$/.exec(condition) || fail(400, 'ZCQL QUERY ERROR', condition);
      if (!COLUMNS.includes(column)) fail(400, 'ZCQL QUERY ERROR', column);
      const wanted = value.startsWith("'") ? value.slice(1, -1) : Number(value);
      return (row) => COMPARE[operator](row[column], wanted);
    });
    if (conditions.length > 5) fail(400, 'ZCQL QUERY ERROR', 'more than 5 conditions');
    const rows = fake.rows.filter((row) => conditions.every((matches) => matches(row)));
    if (order) rows.sort((a, b) => (a.seq - b.seq) * (order === 'ASC' ? 1 : -1));
    return rows.slice(0, Number(limit)).map((row) => ({ AuditEvents: shape(row, columns.split(', ')) }));
  }

  function insert(input) {
    if (Object.keys(input).sort().join() !== [...COLUMNS].sort().join()) fail(400, 'INVALID_COLUMN');
    if (input.details.length > 10_000) fail(400, 'INVALID_LENGTH');
    if (fake.unique.some((column) => fake.rows.some((row) => row[column] === input[column]))) fail(409, 'DUPLICATE_VALUE');
    const row = { ROWID: String(nextId--), ...input }; // falling, because ROWID order is not insertion order
    fake.rows.push(row);
    return shape(row, Object.keys(row));
  }

  function run({ method, path, body }) {
    if (path === '/query') return zcql(body.query);
    if (path === '/table/AuditEvents/row' && method === 'POST') return body.map(insert);
    if (path === '/table/AuditEvents/column') {
      return COLUMNS.map((name) => ({ column_name: name, is_unique: fake.unique.includes(name) }));
    }
    return fail(404, 'INVALID_URL', path);
  }

  const server = http.createServer(async (req, res) => {
    let text = '';
    for await (const chunk of req) text += chunk;
    const request = { method: req.method, path: req.url.replace(PROJECT, ''), body: text ? JSON.parse(text) : null, auth: req.headers.authorization };
    fake.requests.push(request);
    const action = await fake.intercept(request);
    let status = 200;
    let data;
    try {
      if (request.auth !== 'Zoho-oauthtoken fake-admin-token') fail(401, 'INVALID_TOKEN');
      if (action === 'busy') fail(429, 'TOO_MANY_REQUESTS');
      if (action === 'broken') fail(500, 'INTERNAL_SERVER_ERROR', 'internal detail');
      data = run(request);
    } catch (error) {
      status = error.status || 400;
      data = { error_code: error.code, message: error.message };
    }
    if (action === 'lose-answer') return req.socket.destroy();
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ status: status === 200 ? 'success' : 'failure', data }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  process.env.X_ZOHO_CATALYST_CONSOLE_URL = `http://127.0.0.1:${server.address().port}`;
  fake.stop = () => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  };
  return fake;
}

module.exports = { startFakeCatalyst, HEADERS };
