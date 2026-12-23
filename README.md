# JSON Workbench

JSON Workbench is a self-hosted browser workspace for formatting, validating, comparing, querying, and converting JSON. Processing runs in a local browser worker. SQLite history is opt-in and privacy mode starts enabled.

## Run with Docker

```sh
docker compose up -d --build
docker compose ps
```

Open [JSON Workbench](http://localhost:1000). Compose binds to loopback and stores the database in the `json-workbench-data` volume. The health endpoint is available at [localhost:1000/api/health](http://localhost:1000/api/health).

The initial build fetches official base images and dependencies. To transfer an already built image to an offline machine with the same architecture, copy the archive and `docker-compose.yml` to that machine.

```sh
# On the connected machine
docker save -o json-workbench.tar json-workbench:latest

# On the offline machine
docker load -i json-workbench.tar
docker compose up -d --no-build --pull never
```

Build on the target architecture or specify its platform when building an image for transfer. The image includes the frontend bundle and does not need a registry, CDN, or remote service at runtime. The source image archive does not include history.

## Use the workspace

Paste or open a UTF-8 document. Beautify, Minify, and Validate run on the Input panel. The editor toolbar includes sorting, repair previews, transformations, history, undo, and redo. Use **Highlight errors** to toggle underlining of invalid tokens while keeping validation messages and line and column information. Press Ctrl+Enter or Cmd+Enter to beautify. Ctrl+F or Cmd+F opens literal search and replace in the focused editor. The editor splitter also responds to arrow keys.

The Tree viewer supports paged child expansion and key/value search. JSONPath supports root, property names, quoted bracket keys, array indexes, wildcards, and recursive descent. Filters, scripts, unions, and slices are outside the supported subset. Structural diff preserves array order and can ignore object key order. Duplicate-key occurrences are preserved in the formatting pipeline and reported as warnings.

Repair previews removal of trailing commas. Use the output as input only after reviewing the proposed result. Enhanced search supports a restricted regular-expression subset in the worker. Choose Convert to turn editor input into YAML or CSV, or to parse those formats back into JSON. CSV import treats cells as strings, and the default CSV export escapes spreadsheet formulas. YAML conversion rejects aliases, explicit tags, and shapes that cannot map safely to JSON.

### Helm Templates

Open **Helm Templates**, paste JSON or import the current editor input, and choose **Find variables**. Use `{{ NAME }}` or `{{ .Values.path.name }}` as a value, with or without surrounding quotes. Placeholders also work inside a larger JSON string. Substitutions are JSON strings, including values with quotes, backslashes, newlines, or dollar signs. Property names remain fixed.

Enter variable values in the side panel. They stay in tab memory, including when you switch workspaces, and clear on reload or **Clear all values**. Variables start marked Private, and **Preview JSON** masks them until you choose to reveal them. Copying resolved JSON with private values requires confirmation. **Import local values** reads a previously downloaded values file or a JSON/YAML mapping of matching variable names into the current tab. Imported values are marked Private.

Choose **Generate Helm template** for an existing chart. The generated manifest references `workbench.variables` and contains no values from the variable panel. Dotted names are literal keys in that map, so `{{ .Values.db.password }}` maps to `"db.password"` in the downloaded values example. Put the manifest in your chart's `templates/` directory. Public-only configurations produce a ConfigMap. If any used variable is Private, the entire `config.json` is placed in a Kubernetes Secret. Keep literal credentials out of the JSON template and keep the optional plaintext `values.local.yaml` outside version control. Render locally with `helm template my-release ./my-chart -f /path/to/values.local.yaml`. [Kubernetes ConfigMaps and confidential data](https://kubernetes.io/docs/concepts/configuration/configmap/)

Enable history in Settings to save or restore a document. The default limits are 30 unpinned entries, 1 MiB per document, 7 days for unpinned entries, and 25 MiB total. A fixed 2,000-entry cap also bounds database metadata. Pin a document to exclude it from ordinary eviction. Privacy mode disables saves and restores, and History still provides controls to delete existing entries.

## Local development

Use Node 22.12+ or 24 and Python 3.12+. In the project root:

```sh
npm --prefix frontend ci --ignore-scripts
npm --prefix frontend run build
python -m venv .venv
# Activate .venv using the command for your shell.
python -m pip install -r backend/requirements.txt
python -m uvicorn backend.app.main:app --host 127.0.0.1 --port 1000 --no-access-log
```

For frontend development run the backend command above with `--port 8080`, then run `npm --prefix frontend run dev`. Open [localhost:1000](http://localhost:1000) for the Vite dev server, which proxies local API requests to port 8080.

```sh
npm --prefix frontend test
python -m unittest discover -s backend/tests
```

To run the browser tests, install the Playwright browser with `npx playwright install chromium` from `frontend/`, or set `WORKBENCH_BROWSER` to a local Chromium executable. Set `WORKBENCH_DATABASE` to a **disposable** path before starting the test service. Run `npx playwright test` from `frontend/` and set `WORKBENCH_TEST_URL` to override the default URL.

## Deployment and security notes

Use `.env.example` for the port, allowed hosts, and request limit. For intentional LAN access, bind to a specific LAN address and add that address or hostname to `WORKBENCH_ALLOWED_HOSTS`. LAN users share one local database and settings. The app has no authentication or native TLS. Use an authenticated TLS reverse proxy or isolated network for shared access, and keep the service off the public internet. HTTPS termination requires an explicit Compose command override to replace `--no-proxy-headers` with `--proxy-headers --forwarded-allow-ips <proxy-address>`. Preserve the original Host and restrict the allowlist to the proxy address.

SQLite does not provide application-level encryption. Entry deletion does not guarantee forensic erasure. Clearing an editor does not erase undo buffers, browser memory, clipboard contents, or downloaded files. See [security notes](SECURITY.md), [architecture](docs/architecture.md), and [dependency review](docs/dependency-review.md).
