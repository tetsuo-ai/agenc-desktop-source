# Plan: `GET /notes/search` with pagination

## Context

notebook currently exposes `GET /notes` (all notes), `POST /notes`, `POST /notes/:id/archive` and `DELETE /notes/:id` over a `NoteStore` with JSON file persistence. There is no way to filter or page results. This adds a read-only search endpoint, `GET /notes/search?q=<text>&limit=<n>&offset=<n>`, that returns an envelope `{notes, total, limit, offset}` so clients can page through matches.

Decisions confirmed with the user:

- Response shape: envelope `{notes, total, limit, offset}`, where `total` is the full match count, not the page size.
- `limit` defaults to 20 and may not exceed 100 (above 100 → 400). `offset` defaults to 0.
- Both must be non-negative integers when present, otherwise the request fails with 400.

## Design

Search lives in the store (data layer, unit-testable). HTTP parsing and validation live in the server, which matches the existing layering. The endpoint is read-only: it never calls `persist()` and writes no file.

### 1. `src/store.js`: add a `search()` method

```js
search(query, { limit = 20, offset = 0 } = {}) {
  const q = String(query ?? "").trim().toLowerCase();
  const matches = this.list().filter((note) =>
    q === "" ? true : note.title.toLowerCase().includes(q)
  );
  return {
    total: matches.length,
    notes: matches.slice(offset, offset + limit),
  };
}
```

- Case-insensitive substring match on `title`. An empty or blank `q` matches everything.
- Id order is preserved, because Map iteration follows insertion order.
- Assumes `limit` and `offset` are already validated non-negative integers (the server's job).
- Purely additive: `add`, `list`, `archive`, `remove`, `toJSON` and `fromJSON` stay untouched.

### 2. `src/server.js`: new GET route and parameter validation

1. Widen the destructure on line 40 to `const { pathname, searchParams } = new URL(req.url, "http://localhost")`.
2. Add the new branch right after the existing `GET /notes` branch. It is an exact match, not a pattern, so it cannot shadow anything:

```js
if (req.method === "GET" && pathname === "/notes/search") {
  const { limit, offset } = parsePageParams(searchParams);
  const q = searchParams.get("q") ?? "";
  return send(res, 200, { ...store.search(q, { limit, offset }), limit, offset });
}
```

3. Add a small module-local helper `parsePageParams(searchParams)` in `server.js`. It stays out of `validate.js`, which holds title rules; paging is an HTTP concern.
   - `limit`: absent → 20. It must match `/^\d+$/` and be ≤ 100, otherwise throw `Error("invalid limit")`.
   - `offset`: absent → 0. It must match `/^\d+$/`, otherwise throw `Error("invalid offset")`.
   - `limit=0` is legal: an empty page with the correct `total`.
4. Map the new errors to 400 in the existing catch branch, next to the title errors.

### 3. `test/search.test.js`: new tests

| Case | Request | Expected |
| --- | --- | --- |
| Match | `?q=milk` | 200, one note, `total: 1` |
| No match | `?q=zzz` | 200, `notes: []`, `total: 0` |
| Empty query | `?q=` | 200, every note, in id order |
| Paging | `?limit=2&offset=1` | 200, the second and third notes |
| Past the end | `?offset=50` | 200, `notes: []`, full `total` |
| Bad limit | `?limit=-1`, `?limit=abc`, `?limit=101` | 400 |
| Bad offset | `?offset=-3`, `?offset=1.5` | 400 |

Store-level tests cover `search()` directly with a fresh `NoteStore`, so they need no server:

```js
test("search pages matches in id order", () => {
  const store = new NoteStore();
  for (const title of ["milk", "bread", "milk tea", "eggs"]) store.add(title);
  assert.deepEqual(store.search("milk", { limit: 1, offset: 1 }), {
    total: 2,
    notes: [store.list()[2]],
  });
});
```

## What could break in the existing tests

- **Route order.** The new branch sits after `GET /notes` and matches `/notes/search` exactly, so `GET /notes/:id` style routes are not affected. If a future `GET /notes/:id` route used a pattern, `search` would have to stay above it.
- **Error mapping.** The catch branch currently maps unknown errors to 500. The two new messages must be matched before that fallback, or bad paging would surface as a server error.
- **Persistence tests.** They count file writes. Search performs none, so their counts stay the same.
- **The concurrency test** from turn 5 starts two servers on the same data file. It does not call the new route, but it shares the helper that builds URLs, which gains no new parameters.

> Nothing in this plan changes the storage format, so no migration is needed and existing data files keep working.

## Files touched

1. `src/store.js`: `search()` method.
2. `src/server.js`: route, `parsePageParams`, error mapping.
3. `test/search.test.js`: new endpoint and store tests.
4. `README.md`: one line under "Endpoints" describing the new route.

## Verification

Run `npm test`. All 35 existing tests and the new ones should pass. Then start the server and try `curl "http://127.0.0.1:5190/notes/search?q=milk&limit=1"` by hand to see the envelope.

## Rollback

The change is additive. Reverting the three source files removes the route without touching stored data. No flag is needed, because nothing calls the endpoint until a client opts in.

## Open questions

- Should `q` also match note bodies? Today it matches titles only, which keeps the scan cheap. Matching bodies would need a length cap on `q` and a second test table.
- Should the envelope carry a `next` link? The client can compute `offset + limit` itself, so the first version leaves it out.
- Do archived notes belong in results? They do today, because `list()` returns them. If the answer is no, `search()` filters on `note.archived` before counting, and `total` changes meaning.

## Out of scope

- Sorting options (`sort=title`, `sort=created`).
- Full-text ranking, stemming and fuzzy matching.
- Rate limiting for the new route. The existing server applies none to reads.
