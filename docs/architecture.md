# Architecture

```text
Browser   CodeMirror, vanilla ES modules, bundled CSS
   ├── local worker   JSON token tree, tools, YAML parser
   └── same-origin API   service settings and opt-in history
                         FastAPI → parameterized sqlite3 → persistent volume
```

- `frontend/src/main.js` wires the editor, navigation, and settings. `tools.js` implements the individual tool views. Editor integration is isolated in `editors.js`.
- `frontend/src/json/` stores numbers, strings, and property delimiters as source tokens and retains object entries in order. Native JSON decoding is used on individual string tokens to compare keys and interpret strings. The formatter never reserializes a JavaScript number or object.
- `worker.js` runs processing off the UI thread. The client terminates obsolete or timed-out jobs. File size, parser depth, node count, query results, and generated preview sizes are bounded.
- `backend/app/` serves the production bundle and implements the same-origin history and settings endpoints. The SQLite write transaction serializes privacy checks and retention with document writes. The database stores input and metadata. It does not store derived output.
- `Dockerfile` builds assets with Node and serves them from a non-root, Python-only runtime. Compose persists the database independently of the container.

Browser preferences contain only appearance and formatting settings. No application code persists drafts or calls any remote endpoint. History settings apply to the service as a whole. This is a single-user local deployment.
