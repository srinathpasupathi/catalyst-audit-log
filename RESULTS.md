# Test results

What happened when this app ran on a live Catalyst project. All events were made up.

I work on Catalyst at Zoho. This is my own example, not an official Zoho product.

## Setup

| | |
|---|---|
| Test date | 25 December 2026 |
| Catalyst environment | Development, shared with other tests |
| Data centre | India (`.in`) |
| Function | Advanced I/O, stack `node24` |
| Table | Columns created as in the README. The App User role still had its default Select permission |

These are observations from one morning, not guarantees.

The races ran in two ways. Over HTTP, Catalyst refuses some simultaneous requests with 429 before they reach the function. So the same `append()` also ran in a temporary function that started all calls together with `Promise.all`. That function also filled the table for the size tests, with correctly linked entries. It is not part of this repo.

## Requests

```text
POST /events, new event                          201  created: true, seq 1
POST /events, same event again                   200  created: false, same entry
POST /events, same event_id, other details       409  This event_id is already used for a different event
POST /events, event_id too short                 400
POST /events, body is not JSON                   400  Body is not valid JSON
POST /events, read key                           401
GET  /events, write key or wrong key             401
GET  /verify, no key                             401
PUT, PATCH, DELETE /events                       404  No such route
```

`getAllColumns()` works with admin scope inside the function and reports `is_unique` as a boolean, `true` for `seq` and `event_id`. A BigInt column can be unique.

## Writers at the same time

| Test | Runs | Stored | Longest wait | Collisions, tried again |
|---|---|---|---|---|
| 20 writers inside one function | 5 | 20 every time | 0.67 to 0.86 s | 51 to 62 |
| 40 writers inside one function | 3 | 40 every time | 1.43 to 1.63 s | 158 to 165 |
| The same event 20 times, inside one function | 3 | 1 every time, 19 got the stored entry | 0.13 to 0.14 s | 19 |

In the runs with 40 writers, Data Store also answered 429 to 5, 9 and 9 calls. `append()` tried again. No writer gave up with a 503.

Over HTTP, 25 requests at once:

| Run | 201 | 429 from Catalyst | 503 from this app | Slowest 201 |
|---|---|---|---|---|
| 1 | 15 | 10 | 0 | 1.09 s |
| 2 | 18 | 7 | 0 | 0.84 s |
| 3 | 15 | 10 | 0 | 0.65 s |
| 4 | 17 | 8 | 0 | 0.95 s |

All refused events were stored when they were sent again one second later, with the same `event_id`.

After all of this, `/verify` found one chain without a gap:

```json
{"ok":true,"checked":329,"last":{"seq":329,"hash":"1ee73dc9..."},"more":false}
```

## What is stored comes back unchanged

Each case was sent, read back with a search, and compared. `/verify` then calculated the hashes from the stored text.

| `details` | Length as stored | Same |
|---|---|---|
| Quotes, backslashes, line breaks, HTML, control characters, emoji, half of an emoji | 210 | yes |
| Quotes, backslashes, `é` and emoji, repeated | 8,000 | yes |
| One long text | 8,000 | yes |
| Only backslashes | 7,988 | yes |
| A space as name and value | 9 | yes |

## Search

- `actor`, `action`, `object`, `from` and `before` in one query returned the right 8 entries. So did `actor`, `object`, `from`, `to` and `before`, with a limit.
- `ORDER BY seq` sorts by number: entries 9, 10, 99, 100, 999 and 1000 came in the right order in exports and in `/verify`.
- `actor=USER:RACE` found the entries of `user:race`, as the README says.

## Size and time

| Request | Answer | Time |
|---|---|---|
| Export of 300 entries with 8,000 characters each, NDJSON | 2.5 MB, complete | 2.6 s |
| The same as CSV | 2.5 MB, complete | 2.8 s |
| Export of 300 entries with 8,000 characters each, all quotes, NDJSON | 4.9 MB, complete | 2.9 s |
| The same as CSV | 3.7 MB | 3.6 s |
| Search with `limit=300`, large entries | 2.5 MB | 2.6 s |
| `/verify`, 3,000 entries, mostly small, 3 runs | `checked: 3000` | 0.47 to 0.56 s |
| `/verify`, 3,000 entries with 8,000 characters each, 3 runs | `checked: 3000` | 0.61 to 0.65 s |

Times were measured at the client and include the download.

## Changes made directly in the table

The log had 6,934 entries and a checkpoint for the last one. Then rows were changed with ZCQL, past the function.

| Change | `/verify` | Checkpoint script |
|---|---|---|
| `actor_name` of entry 6932 changed | `content does not match its hash`, entry 6932 | The same, exit code 1 |
| After that, the hashes of 6932 to 6934 calculated again and written | `ok: true` | `PROBLEM at entry 6934: differs from the known hash`, exit code 1 |
| After that, the last entry deleted | `ok: true` | `PROBLEM at entry 6934: missing`, exit code 1 |
| After that, entry 6932 deleted | `missing`, entry 6932 | Not run |

Lines two and three are the reason for the checkpoint file: the chain alone does not show them.

## Not tested live

- Connections that break in the middle of a write, a table without the unique columns, and a writer that gives up after 12 seconds. The local tests cover these.
- Removing the App User permission
- Production environment and other data centres
- Many writers over hours, and a log with more than 7,000 entries
