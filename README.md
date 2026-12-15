<p align="center"><img src="logo.png" alt="Stuntman" width=""></p>

# Stuntman

Mock an API offline from its spec, with realistic fake data, so a connector or any other client can be tested without the real system.

Stuntman reads an OpenAPI or Swagger spec (JSON or YAML, a file or a URL), or a `catalog.json` that Claude made from a PDF or Word document. It builds a stateful mock server for it: records can be created, changed and deleted, and the changes stay until you reset. Everything is in this folder. Needs Node 18 or newer; the one dependency (js-yaml) is included.

## Start

```
node stuntman.js dash                       # the dashboard at http://localhost:5099
node stuntman.js up <spec file or URL>      # build and start one mock straight away
node stuntman.js up spec.json --port 5200 --name my-api --rows 50
```

`up` prints the URL and the credentials. Two example mocks (Source on port 5101, Target on 5102) come with the tool.

## Use it as a Claude skill

In Claude Code, type `/stuntman <spec> <port>`, for example `/stuntman C:\specs\api.yaml 5200`, or just ask: "mock this API from this spec". The spec can be a file, a URL, or a PDF or Word document. Claude builds the mock, starts it and gives you the URL and credentials. For a PDF or Word document Claude first reads it and writes the `catalog.json` itself. Then open the dashboard (`node stuntman.js dash`) to pick endpoints, change data and see the calls. For a connector-scout contract use the connector-dojo skill instead.

## The dashboard (port 5099)

- One card per mock: start, stop, open its UI, connect details, edit, reset, duplicate, export, delete.
- Start all / Stop all, search and filters, an Activity drawer with the live log and fault injection.
- New mock from a file, a URL or an import. Edit a mock's endpoints, data and JSON; update it from the spec URL again.
- Mocks run as background processes, so they keep running when you close the dashboard.
- Settings: dashboard port, host name used in URLs, and the effects.

## The mock UI (`/_stuntman` on the mock's port)

A menu on the left:

- **Overview:** numbers, calls over the last 5 minutes, response codes, busiest endpoints, what is switched on.
- **Data:** one page per resource (search, create, edit, nested records, duplicate, delete) and **Changes** (what differs from the seeded data).
- **API:** **Endpoints** (declared query parameters, coverage, expected calls per endpoint), **Requests** (live log with filters, copy as curl or PowerShell, replay) and **Try it**.
- **Configuration:** **Authentication** (credentials, token lifetime, revoke tokens), **Errors & delay** (failures on the next call or by chance, latency) and **Limits** (strict query parameters, rate limit, paging per resource).

## Query parameters

On lists: `field=value`, `field__contains|startswith|endswith|gt|gte|lt|lte|ne`, `filter=a eq "x" and b co "y"` (SCIM operators), `filter[field][_eq]`, `sort=-name`, `q`, `fields`, `limit/offset`, `page/pageSize`, `startIndex/count`. Strict mode answers 400 for anything unknown.

## Files

| File | What |
|---|---|
| `stuntman.js` | the command line and the dashboard server |
| `server.js` | the mock server |
| `dash.html`, `ui/` | the dashboard and the mock UI |
| `person.js`, `data/` | European fake person data |
| `mocks/<name>/` | one folder per mock: `endpoints.json`, `catalog.json`, `mock.log` |
| `settings.json` | dashboard port, host, effects |
| `VERSION` | the version shown in both UIs |
| `test/test.js` | self-check: `node test/test.js` |

See `SKILL.md` for how Claude uses the tool, and `CHANGELOG.md` for what changed.
