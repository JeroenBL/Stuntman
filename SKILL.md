---
name: stuntman
description: Build and run a stateful mock API from an API specification (OpenAPI/Swagger JSON or YAML, or a PDF/Word document) so a connector or any client can be tested offline. The user picks which endpoints are mocked in a browser page. Use when the user wants to mock, stub or dry-run an API from a spec, or says "stuntman". For a connector-scout contract use connector-dojo instead.
argument-hint: <path to the spec: .json .yaml .yml .pdf .docx> <port>
---

# Stuntman

A tool (`<skill>/stuntman.js`, Node 18+, one vendored dependency: js-yaml) plus this skill. The tool does everything deterministic; you only handle what it cannot read. The mock server is `<skill>/server.js`, a copy of connector-dojo's, so its browser UI is at `http://localhost:<port>/_stuntman` and it has the same `/_stuntman/*` control endpoints, failure injection and `endpoints.json` shape (see `../connector-dojo/SKILL.md`).

Never call a real API. The spec is the only source: invent no endpoint and no field it does not show.

## Steps

1. **Get the spec and a port** (ask for the port when missing). All mocks live in `<skill>/mocks/<name>/endpoints.json` (the skill folder, not the working folder) unless the user says otherwise.
2. **Make a catalog.**
   - `.json`, `.yaml`, `.yml` (OpenAPI 3 or Swagger 2): nothing to do, the tool reads it directly.
   - `.pdf`, `.docx`, or any other document: read it yourself (PDF with Read; docx via the docx skill or by unzipping `word/document.xml`) and write `catalog.json` next to it in the shape below. Only endpoints the document describes (a resource with no schema gets no seed rows); leave `requestSchema`/`responseSchema` out where it shows no fields, and say so in your reply. Check it: `node <skill>/stuntman.js parse catalog.json` must print it back without error.
3. **Open the dashboard.** Run `node <skill>/stuntman.js dash --spec <spec or catalog.json>` in the background (`--dash-port` default 5099, `--no-open` keeps the browser closed). `--root` is the folder whose `mocks/` subfolder holds the mocks (default: the skill folder, so all mocks are in one place; leave it out). The page at `http://localhost:5099/` shows a card per mock (`<root>/mocks/*/endpoints.json`) with Start/Stop, port, Reset data, Open UI (the mock's `/_stuntman` page), Copy URL and live counts. `+ New mock from a spec` opens the endpoint picker: operations grouped by tag, filter, per-group all/none, name and port, **Build mock** (optionally starts it). Operations that do not fit (actions such as `POST /users/{id}/enable`, single-object GETs, the OAuth token endpoint) are greyed with the reason. Tell the user to build and start from the page. **Edit** on a card opens the editor: General (name, port, base path, auth), Endpoints (tick or untick every operation of the spec, set the success status; adding one rebuilds only the new resource and keeps hand-edited data), Data (an editable grid of the seed rows per resource, required fields, paging) and JSON (the raw `endpoints.json`). Save validates, keeps `endpoints.json.bak` and restarts a running mock. A mock built by the dashboard keeps its spec as `catalog.json` next to `endpoints.json`; an older mock can get one with **Load spec** on the Endpoints tab.
   - Mocks run inside the dashboard process: stopping the dashboard stops them. You started it, so stop that task when the user is done, only then.
   - Without a browser, or when the user names the endpoints: `node <skill>/stuntman.js build <spec> --port <port> [--out <skill>/mocks/<name>] [--include <regex>]... [--exclude <regex>]...`. A regex is tested on `METHOD /path`, case-insensitive. No `--include` means all.
4. **Report.** Base URL (`http://localhost:<port><basePath>`), the `auth` block (credentials are generated: `stuntman` / `stuntman-secret`, token `stuntman-token`, key `stuntman-key`), the resources, what was skipped and why. Without the dashboard, start a mock with `node <skill>/stuntman.js serve <folder>/endpoints.json` (in the background, only when asked).

## Default mocks

Two mocks ship in `<skill>/mocks/` and show up as cards in the dashboard: **Basic-Example-Target-API** (card "Example Target API", port 5102, users, roles, authorizations) and **Basic-Example-Source-API** (port 5101, employees with contracts, departments). Their specs are in `<skill>/specs/` (downloaded from SwaggerHub, ConnectorTeam, version 1.0). Rebuild with `node <skill>/stuntman.js build <skill>/specs/<file>.json --port <port> --out <skill>/mocks/<name> --title <card name>`. Both use OAuth2 (`stuntman` / `stuntman-secret`, token endpoint `/api/oauth/token`): the specs have no security scheme, so the tool assumes it from the token endpoint.

## What the tool derives

- **Resources** from paths: `/x` and `/x/{id}` form one resource (list, create, get, update, delete). The resource with the most selected operations is the main one (20 seed rows), the others get 3.
- **Seed rows** from the response schema (`example` wins for the first row, except for personal fields), deterministic. People come from `person.js`: one consistent record per row (name with its prefix, e-mail and user name, phone, birth date, address, job title, department), European only, with their real spelling (ä ö ü ß, é è ê ë ç, å ø ñ, ł ż č ř ...): Dutch, Belgian, German, French, Swedish, Spanish, Polish, Czech; e-mail and user names are transliterated to ASCII on `example.com`. All fields, also read-only ones; `writeOnly` ones are left out.
- **Lookups and patches:** `/users/employeeid/{employeeid}` and `/authorizations/user/{userId}` are field lookups on the main resource, `PATCH /employees/{id}/businessemail` is a partial update, and a PATCH body that is a JSON Patch array (`[{op, path, value}]`) is applied.
- **List envelope** (`items` + `total`), **paging** (`limit`/`offset` or `page`/`pageSize` query parameters), **required fields** (create request schema), **auth** (basic, bearer, header API key, OAuth2 client credentials/password).

## Limits (say so when asked)

One schema per resource (the detail schema is also used for the list); no envelope around single items; ids are strings in the store; no field validation beyond `required`; an API key in the query string, mutual TLS and non-CRUD actions are not mocked; a spec with deeply recursive schemas is cut off after 4 `$ref` hops. The mock mirrors the spec, not the real API.

## catalog.json shape

```json
{
  "title": "Acme", "basePath": "/api/v1",
  "auth": { "type": "bearer", "token": "stuntman-token" },
  "operations": [
    { "method": "GET", "path": "/users", "tag": "Users", "summary": "List users", "successStatus": 200,
      "query": [{ "name": "limit", "default": 50 }, { "name": "offset" }],
      "responseSchema": { "type": "object", "properties": { "items": { "type": "array", "items": { "type": "object", "properties": { "id": { "type": "integer" }, "userName": { "type": "string" } } } }, "total": { "type": "integer" } } } },
    { "method": "POST", "path": "/users", "successStatus": 201, "requestSchema": { "type": "object", "required": ["userName"], "properties": { "userName": { "type": "string" } } } }
  ]
}
```

`auth.type`: `none | basic | bearer | apikey | oauth2` with the fields from the `auth` block of `endpoints.json`. Paths are relative to `basePath`. Schemas are plain JSON schema with no `$ref`.

## Quick start without the picker

`node <skill>/stuntman.js up <spec path or URL> [--port N] [--name n] [--title t] [--rows N] [--force]` builds a mock with every endpoint the tool can mock, starts it in the background (it keeps running until stopped from the dashboard) and prints the base URL and the credentials. A SwaggerHub page link works as the URL. An existing mock of that name is only replaced with `--force`.

## Testing token handling

On an OAuth2 mock, the mock UI's Configuration > Authentication page has "Access tokens": set how many seconds a token lives (0 = never; `auth.tokenTtlSec` in endpoints.json sets the start value) and "Revoke all tokens now". An expired or revoked token gets a 401, so the connector has to log in again.

## Settings

The dashboard's "Settings" button edits `<skill>/settings.json`: the dashboard port (default 5099, the dashboard moves to the new port when saved; `--dash-port` still wins on the command line), the address shown in links and in Connect (default `localhost`; use a machine name or IP so others can reach the mocks, which listen on all interfaces), and whether the animations are on. The mock UIs follow the animation setting.

## More on the mock UI

- **Changes** tab: created, updated (field by field, before and after) and deleted records since the last reset or "Mark as baseline". Shows what a connector actually wrote.
- **Expected calls**: in the Endpoints tab set a min and max number of calls per endpoint; each row shows met or not met, and "Copy report" gives PASS/FAIL lines. Saved in endpoints.json (`expect`).
- **Limits** (Configuration > Limits): a rate limit (calls per window, then 429 with retry-after) and paging (none, offset or page, with a page size) per resource. Live, and saved in endpoints.json (`rateLimit`, `resource.pagination`).
- A mock built from a URL remembers it (`sourceUrl` in catalog.json); the dashboard's Edit > Endpoints tab has an "Update from URL" field that fetches it again and shows what changed.

## Query parameters
List endpoints understand: `field=value`, `field__contains|startswith|endswith|gt|gte|lt|lte|ne=value`, `filter=a eq "x" and b co "y" or c pr` (SCIM operators eq ne co sw ew gt ge lt le pr), `filter[field][_eq]=v`, `sort=-name` (also `sort=name:desc`, `orderBy`, `order=desc`), `q` / `search` (any field), `fields=a,b`, `limit/offset`, `page/pageSize` and SCIM `startIndex/count`. Parameters a spec declares are read into `endpoints.json` (`query`: name, type, required, enum, default) and shown in the Endpoints tab and as clickable chips in Try it. Configuration > Limits has a **Strict** switch (`strictQuery` in `endpoints.json`): the mock then answers 400 for an unknown parameter, a missing required one, a value outside an enum, or an unreadable `filter`.
