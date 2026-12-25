# Audit log on Catalyst by Zoho

An audit log API on [Catalyst by Zoho](https://catalyst.zoho.com/) that records who did what, when and to which object, and links the entries with hashes so that later changes show.

I work on Catalyst at Zoho. This is my own example, not an official Zoho product.

**About Catalyst by Zoho:** it is an [agent-ready, full-stack cloud](https://catalyst.zoho.com/). One project brings front-end hosting, functions, app hosting, databases, file storage, sign-in, jobs, events and AI services. Coding agents can work with it through [agent skills](https://catalyst.zoho.com/catalyst-agent-skills.html), an [MCP server](https://docs.catalyst.zoho.com/en/ai-toolkit/catalyst-mcp-server/overview/) and a [CLI mode without prompts](https://docs.catalyst.zoho.com/en/ai-toolkit/ni-cli/motivation/).

What it does:

- Stores events that your apps send. There is no route to change or delete one.
- Finds events by actor, action, object and time.
- Exports everything as NDJSON or CSV.
- Checks the hash chain, and names the first entry that does not fit.
- Has a script that keeps the latest hash outside Catalyst. You need that for real protection, see [what the chain proves](#what-the-hash-chain-proves).

## Status

**Run live on 25 December 2026** in the Development environment of a Catalyst project, India data centre, with made-up events. [RESULTS.md](RESULTS.md) has the numbers.

- **Run live:** all routes, wrong and missing keys, bad input, 20 and 40 writers at the same time, the same event sent 20 times at once, `details` of exactly 8,000 characters, four filters with paging, exports of 300 large entries, `/verify` over 3,000 entries, and the checkpoint script. Rows were also changed and removed directly in the table, to see what `/verify` and the checkpoint notice.
- **Only tested locally:** connections that break in the middle of a write, a table without the unique columns, and a writer that gives up after 12 seconds. There are 38 automated tests on Node 24. They run the real `@zcatalyst` packages against a small fake of the Data Store (`test/fake-catalyst.js`).
- **Not tested:** the Production environment, other data centres, many writers over hours, a log with more than 7,000 entries, and removing the App User permission in step 4.

## How it fits together

```text
your apps --(write key)--> POST /events ----+
                                            |
auditors ---(read key)---> GET /events      +-- function audit_log -- table AuditEvents
                           GET /export      |
                           GET /verify -----+
                                 |
        checkpoint script -------+--> checkpoints.txt, kept somewhere else
```

| File in `functions/audit_log` | What it does |
|---|---|
| `index.js` | Routes and keys |
| `input.js` | Checks everything callers send |
| `audit.js` | Adds an entry to the chain, checks the chain |
| `chain.js` | The hash of an entry. No SDK, also used by the script |
| `store.js` | All SDK calls |

## Quickest way

Clone the repo, open it in a coding agent, and paste the prompt from [PROMPT.md](PROMPT.md).

## Doing it yourself

You need Node.js 22 or later, a Catalyst project, and the Catalyst CLI (`npm install -g zcatalyst-cli`, then `catalyst login`).

1. Install the packages and run the tests.

   ```bash
   npm run setup
   npm test
   ```

2. Link the folder to your project. Check afterwards that the content of `catalyst.json` is unchanged. The project ID is in the [General settings](https://docs.catalyst.zoho.com/en/getting-started/set-up-a-catalyst-project/general-settings/) of your project, and the org ID is part of the [console URL](https://docs.catalyst.zoho.com/en/getting-started/catalyst-organizations/).

   ```bash
   catalyst init --org YOUR_ORG_ID -p YOUR_PROJECT_ID -ni
   ```

3. In the console, open **CloudScale > Data Store** and create the table `AuditEvents`. Names are case-sensitive.

   | Column | Type | Settings |
   |---|---|---|
   | `seq` | BigInt | **Is Unique**, Is Mandatory |
   | `event_id` | Var Char, 64 | **Is Unique**, Is Mandatory |
   | `recorded_at` | BigInt | Is Mandatory, milliseconds since 1970 |
   | `actor_name` | Var Char, 100 | Is Mandatory |
   | `action_name` | Var Char, 100 | Is Mandatory |
   | `object_ref` | Var Char, 100 | Is Mandatory |
   | `details` | Text | Is Mandatory |
   | `prev_hash` | Var Char, 64 | Is Mandatory |
   | `entry_hash` | Var Char, 64 | Is Mandatory |

   **Do not skip Is Unique.** The chain depends on it. The function looks at both columns before its first write and refuses to store anything if one is not unique. [Is Unique cannot be changed after the column exists](https://docs.catalyst.zoho.com/en/cloud-scale/help/data-store/columns/).

4. Remove **all** permissions of the App User role on this table. The function uses admin scope and nobody else needs them.

5. Create two keys, one for writing and one for reading. Put the two **hashes** into the config file and keep the keys somewhere safe. Git ignores the config file.

   ```bash
   npm run new-key
   npm run new-key
   cp functions/audit_log/catalyst-config.example.json functions/audit_log/catalyst-config.json
   ```

   | Variable | Meaning |
   |---|---|
   | `WRITE_KEY_HASH` | Hash of the key for apps that add events. It cannot read |
   | `READ_KEY_HASH` | Hash of the key for search, export and checks. It cannot write |

   If one is missing, malformed, or both are the same, every route answers 503 and the function log says why.

6. Deploy, and note the function URL it prints. If it stops with "socket hang up", run it again.

   ```bash
   catalyst deploy --only functions:audit_log
   ```

7. [Set up checkpoints](#keep-the-latest-hash-somewhere-else).

## The API

Set `URL` to your function URL without a slash at the end.

```bash
# Add an event
curl -X POST "$URL/events" -H "x-audit-key: $WRITE_KEY" -H "content-type: application/json" -d '{
  "event_id": "0b0e7f0e-6c1c-4d0f-9f0e-3f1f6f0a1b2c",
  "actor": "user:42", "action": "invoice.update", "object": "invoice:1042",
  "details": {"field": "total", "from": 100, "to": 120}
}'

# Search, newest first
curl "$URL/events?object=invoice:1042&limit=20" -H "x-audit-key: $READ_KEY"
curl "$URL/events?actor=user:42&from=2026-01-01T00:00:00Z&to=2026-02-01T00:00:00Z" -H "x-audit-key: $READ_KEY"

# Export, oldest first, up to 300 entries in one answer
curl "$URL/export" -H "x-audit-key: $READ_KEY"
curl "$URL/export?after=300&format=csv" -H "x-audit-key: $READ_KEY"

# Check the chain
curl "$URL/verify" -H "x-audit-key: $READ_KEY"
```

| Field | Rule |
|---|---|
| `event_id` | 8 to 64 characters: lower case letters, digits, `.` `_` `:` `-`. You choose it, a lower case UUID is fine |
| `actor`, `action`, `object` | 1 to 100 characters: letters, digits, `.` `_` `:` `@` `/` `+` `-`, starting with a letter or a digit |
| `details` | optional JSON object, up to 8,000 characters as JSON. Characters outside ASCII count as 6 or 12 |

- **Sending an event.** 201 means stored. After a timeout, a 429 or a 503, send the same event with the same `event_id`: you get 200 and the stored entry if it was already there, and it is never stored twice. The same `event_id` with other content gets a 409.
- **Search.** Combine up to four of `actor`, `action`, `object`, `from` (included) and `to` (not included). Text must match as a whole, but **upper and lower case are treated as the same**. For the next page, send `before` with the value of `next_before`. It is `null` when there is no more.
- **Export.** For the next part, send `after` with the last `seq` you got, until no entries come back. 300 entries can be about 5 MB when their `details` are full. Use a smaller `limit` if that is too much for your client.
- **Verify.** Checks up to 3,000 entries per call. If `more` is true, call again with `after` and `hash` from `last`. A problem looks like this:

```json
{ "ok": false, "checked": 2, "last": { "seq": 2, "hash": "..." }, "more": false,
  "problem": { "seq": 3, "reason": "content does not match its hash" } }
```

## How two writers stay in one chain

Each entry has a position, `seq`, and holds the hash of the entry before it. To add one, the function reads the last entry, builds the next one on its hash, and inserts it with the next `seq`.

If two writers read the same last entry, both want the same position. `seq` is unique, so one insert succeeds. The other gets `DUPLICATE_VALUE`, nothing is stored, and it starts again from the new last entry after a short random wait. There is never a second entry on the same position, and never a gap.

A writer that finds no place within 12 seconds answers 503, and your app sends the event again.

## What the hash chain proves

The hash of an entry is made from all its fields and the hash of the entry before it.

**The chain alone shows** that an entry was edited, removed from the middle, or moved, if whoever did it did not repair the chain afterwards. It finds mistakes, stray scripts and careless changes.

**The chain alone does not show:**

- **A rebuilt chain.** The hash has no secret in it. Someone with write access to the table can change an entry, calculate all later hashes again, and `/verify` says that all is well. A project admin has that access, and so does anyone who can deploy code to the project.
- **Missing entries at the end.** Delete the last ten entries, and what is left is still a good chain.
- **That an event is true, or that all events were sent.** The log stores what the holder of the write key says. If an app names the wrong actor, or sends nothing, no hash can tell.

So this is not tamper-proof. For the first two points you need the latest hash in a place that the same people cannot change.

### Keep the latest hash somewhere else

```bash
READ_KEY=... npm run checkpoint -- "$URL" checkpoints.txt
```

The script downloads the whole log, checks every entry on your machine, and compares it with all hashes in `checkpoints.txt`. If all is well, it adds a line with the latest one. If not, it names the entry, adds nothing and ends with exit code 1. It does not rely on `/verify`, because someone who can change the table may also be able to change the function.

To make it useful:

- Run it on a schedule, for example every night, on a machine that is not part of the Catalyst project.
- Keep the file where the project admins cannot rewrite it: a Git repository of another team with protected history, or a mail to an auditor with the last line in it.
- Tell somebody when it fails.

A checkpoint protects the entries up to its `seq`. Entries that are newer than the last one can still be changed without a trace, so the time between two runs is your gap.

### Check it without this code

The export has everything. The hash is SHA-256, in lower case hex, of this JSON array without spaces, in UTF-8:

```text
["audit-v1",seq,event_id,recorded_at,actor,action,object,details,prev_hash]
```

`seq` is a number and the rest are strings, exactly as in the NDJSON export. `details` is the text from the export, not the parsed object. The first entry has 64 zeros as `prev_hash`.

## Things that can catch you out

- **Do not put personal data or secrets into an entry.** You cannot delete one without breaking the chain, for example after a request for erasure. Write `user:42` and keep the name in your own table.
- **All writers wait for the same last position.** That is the price of one chain. Many writers at the same time get slower, not wrong. Measured on 25 December 2026 in the Development environment: with 20 writers at once inside one function, all were done within 0.9 seconds, and with 40 within 1.7 seconds. These are single bursts, not a rate you can count on.
- **Your app must handle a 429.** Catalyst answers 429 itself when too many requests reach your functions at once, before this code runs. In the live test that was 7 to 10 of 25 requests. Send the event again after a second, with the same `event_id`.
- **Log the event in the right order.** The log and your own database are separate. If you save first and log afterwards, a crash in between loses the event. Store the event in your own database together with the change, and send it from there until you get a 200 or 201.
- **`seq` is the order, `recorded_at` is not.** The time comes from the clock of the function. If the event happened earlier, put that time into `details`.
- **Search ignores case, the hash does not.** `user:ann` also finds `USER:ANN`. Choose one spelling for your names.
- **`/verify` reads the table while others write.** That is fine: new entries only come at the end.
- **The table only grows.** There is no clean-up, because removing old entries breaks the check from the start.
- **The SDK needs Node 22 or later.** With Node 20, `npm install @zcatalyst/auth` installs the old 0.0.4 without an error. This repo pins the 1.x versions and uses the `node24` stack.
- **A deploy replaces the environment variables** of the function with the ones in `catalyst-config.json`. To change a key, change its hash there and deploy again.
- **Wrong keys are not limited.** The keys are long and random. For a limit by IP address, put [API Gateway](https://docs.catalyst.zoho.com/en/cloud-scale/help/api-gateway/key-concepts/) in front.

## When not to use this

- You must prove to a court or a regulator that nobody could change the log. Ask what they accept, and look at storage that cannot be overwritten.
- You need to log every read or every request of a busy system. One chain is made for important events, not for access logs.
- You must be able to delete the data of one person from the log.

## Limits

Limits of Catalyst itself that this repo mentions are defaults or what one test project showed, not fixed ceilings. Catalyst support can raise soft limits on request: write to support@zohocatalyst.com with your project, the limit and the number you need. See [Catalyst limits and how to raise them](https://github.com/srinathpasupathi/catalyst-examples/blob/main/limits.md).

## Related examples

- [catalyst-api-keys](https://github.com/srinathpasupathi/catalyst-api-keys): add API keys and rate limits to an API
- [catalyst-calendar-feed](https://github.com/srinathpasupathi/catalyst-calendar-feed): publish events that people subscribe to in their calendar
- [catalyst-cron-heartbeat](https://github.com/srinathpasupathi/catalyst-cron-heartbeat): get an alert when a scheduled job did not run
- [catalyst-feature-flags](https://github.com/srinathpasupathi/catalyst-feature-flags): switch features on for some users without a deployment

All examples, sorted by what you want to build: [catalyst-examples](https://github.com/srinathpasupathi/catalyst-examples).

## License

MIT
