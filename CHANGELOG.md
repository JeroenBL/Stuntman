# Changelog

The version is in the `VERSION` file and shows in the dashboard and in the mock UI.

## 1.0.0

First release.

- Build a stateful mock from an OpenAPI or Swagger spec (JSON, YAML, file or URL), or from a `catalog.json` made from a PDF or Word document.
- Dashboard: cards per mock with start and stop, Start all and Stop all, search and filters, Activity drawer with live log and fault injection, Connect dialog, reset, duplicate, export, import, delete, edit view (General, Endpoints, Data, JSON), update from the spec URL, settings (port, host, effects).
- Mocks run as detached background processes and survive the dashboard closing.
- `node stuntman.js up <spec>` builds and starts a mock in one step.
- Mock UI at `/_stuntman` with a left menu:
  - Overview dashboard: numbers, calls chart, response codes, busiest endpoints, what is switched on.
  - Data pages with search, create, edit, nested records, duplicate and delete. Changes against the seeded data.
  - Endpoints with coverage, declared query parameters and expected calls (at least, at most). Requests log with filters, copy as curl or PowerShell, replay. Try it with prefilled ids and bodies and clickable query parameters.
  - Configuration: authentication (OAuth token lifetime, revoke tokens), failures and latency, rate limit, paging per resource, strict query parameters.
- Query parameters on lists: field filters and operators, SCIM filter expressions, sort, search, fields, limit/offset, page/pageSize, startIndex/count. Declared parameters are read from the spec.
- Realistic European fake person data.
