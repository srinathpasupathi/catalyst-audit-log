'use strict';
const http = require('node:http');
const { sha256 } = require('../functions/audit_log/chain');
const { startFakeCatalyst, HEADERS } = require('./fake-catalyst');

const WRITE = 'write-key-for-tests';
const READ = 'read-key-for-tests';

// Starts the fake Catalyst and the real function behind a real HTTP server.
async function startService(t) {
  const fake = await startFakeCatalyst();
  process.env.WRITE_KEY_HASH = sha256(WRITE);
  process.env.READ_KEY_HASH = sha256(READ);
  const handler = require('../functions/audit_log');
  const server = http.createServer((req, res) => {
    Object.assign(req.headers, HEADERS);
    return handler(req, res);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await fake.stop();
  });

  async function call(method, path, { key, body } = {}) {
    const response = await fetch(url + path, {
      method,
      headers: key ? { 'x-audit-key': key } : {},
      body: body === undefined || typeof body === 'string' ? body : JSON.stringify(body),
    });
    const text = await response.text();
    const isJson = response.headers.get('content-type') === 'application/json';
    return { status: response.status, headers: response.headers, text, body: isJson ? JSON.parse(text) : undefined };
  }
  let count = 0;
  const event = (more = {}) => ({ event_id: `event-${String(++count).padStart(4, '0')}`, actor: 'user:42', action: 'invoice.update', object: 'invoice:1042', ...more });
  const write = (more, key = WRITE) => call('POST', '/events', { key, body: typeof more === 'string' ? more : event(more) });
  const read = (path, key = READ) => call('GET', path, { key });
  const fill = async (n) => { for (let i = 0; i < n; i++) await write({}); };
  return { fake, url, call, write, read, fill };
}

module.exports = { startService, WRITE, READ };
