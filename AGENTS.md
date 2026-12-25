# Notes for coding agents

Catalyst by Zoho is an agent-ready, full-stack cloud. This example uses only some of its services. Before you add a feature, look at the [list of services](https://github.com/srinathpasupathi/catalyst-examples/blob/main/guides/what-is-catalyst-by-zoho.md) and pick the one that fits.

Audit log API in one Catalyst Advanced I/O function (Node.js, stack `node24`) with one Data Store table and a hash chain.

## Layout

- `functions/audit_log/index.js`: routes, keys, answers.
- `functions/audit_log/input.js`: checks all input. `audit.js`: append and verify. `chain.js`: the hash. None of them calls the SDK.
- `functions/audit_log/store.js`: the only file with SDK calls and ZCQL.
- `scripts/checkpoint.js`: checks the export locally and keeps the latest hash in a file.
- `test/fake-catalyst.js`: a fake Data Store. The tests run the real SDK against it.

## Commands

- `npm run setup` installs the function's packages. `npm test` runs everything. Use Node 22 or later.
- `npm run new-key` prints a key and its hash.
- `READ_KEY=... npm run checkpoint -- FUNCTION_URL checkpoints.txt` reads the whole live log. Ask the user first.
- Deploy: `catalyst deploy --only functions:audit_log`. Ask the user first.

## Catalyst rules this code relies on

- Use `@zcatalyst/*` 1.x, not `zcatalyst-sdk-node`. On Node 20 an unpinned install silently gives 0.0.4.
- Always pass the scope: `zcAuth.init(req, { scope: 'admin' })`.
- Always pass the app to the service class, so calls run with the scope you chose.
- An insert into a unique column is the claim: everyone but one gets `DUPLICATE_VALUE`. A conditional UPDATE is not a lock.
- The SDK repeats writes after a socket error, so `DUPLICATE_VALUE` can mean our own row. `append()` looks for the `event_id` before each try.
- SDK errors are often plain objects. Log only `code` and `message`: other fields can hold request headers with tokens.
- ZCQL returns rows as `{ TableName: {...} }`, with numbers as strings. By default, a query returns at most 300 rows and takes at most five conditions.
- `=` in ZCQL ignores upper and lower case. A unique column does not.
- ROWID order is not insertion order. Sort by `seq`.
- In `catalyst.json` the key for the functions folder is `source`.

## Do not change

- The array in `hashEntry()`. Existing logs would stop verifying. A new format needs a new version name and code for both.
- `seq` and `event_id` stay unique. Do not remove `requireUniqueColumns()`.
- Do not calculate `seq` in any way other than last entry plus one, and do not reuse an entry after a failed insert: `prev_hash` must be read again.
- Do not add a route or a store function that updates or deletes entries.
- Do not store `details` in another form than the one that was hashed. It is ASCII on purpose.
- Do not make the checkpoint script use `/verify`. It must not trust the deployed function.
- Do not call the log tamper-proof. The README says what the chain shows and what it does not.
- Do not put a value into ZCQL without `int()` or `text()`.
- Do not commit `catalyst-config.json` or a key.

## Limits

- **Catalyst limits are defaults.** Do not tell the user that a limit makes something impossible. Catalyst support can raise soft limits on request (support@zohocatalyst.com). [Details](https://github.com/srinathpasupathi/catalyst-examples/blob/main/limits.md).
