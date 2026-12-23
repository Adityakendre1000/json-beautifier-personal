# JSON Workbench

JSON Workbench is a self-hosted browser workspace for formatting, validating, comparing, querying, and converting JSON. Processing runs in a local browser worker. SQLite history is opt-in and privacy mode starts enabled.

## Run with Docker

```sh
docker compose up -d --build
docker compose ps
```

Open [JSON Workbench](http://localhost:8080). Compose binds to loopback and stores the database in the `json-workbench-data` volume. The health endpoint is available at [localhost:8080/api/health](http://localhost:8080/api/health).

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

Paste or open a UTF-8 document. Beautify, Minify, and Validate run on the Input panel. Use the toolbar menu for sorting, repair previews, transformations, and history. Press Ctrl+Enter or Cmd+Enter to beautify. Ctrl+F or Cmd+F opens literal search and replace in the focused editor. The editor splitter also responds to arrow keys.

The Tree viewer supports paged child expansion and key/value search. JSONPath supports root, property names, quoted bracket keys, array indexes, wildcards, and recursive descent. Filters, scripts, unions, and slices are outside the supported subset. Structural diff preserves array order and can ignore object key order. Duplicate-key occurrences are preserved in the formatting pipeline and reported as warnings.

Repair previews removal of trailing commas. Use the output as input only after reviewing the proposed result. Enhanced search supports a restricted regular-expression subset in the worker. Choose Convert to turn editor input into YAML or CSV, or to parse those formats back into JSON. CSV import treats cells as strings, and the default CSV export escapes spreadsheet formulas. YAML conversion rejects aliases, explicit tags, and shapes that cannot map safely to JSON.

Enable history in Settings to save or restore a document. The default limits are 30 unpinned entries, 1 MiB per document, 7 days for unpinned entries, and 25 MiB total. A fixed 2,000-entry cap also bounds database metadata. Pin a document to exclude it from ordinary eviction. Privacy mode disables saves and restores, and History still provides controls to delete existing entries.

## Local development

Use Node 22.12+ or 24 and Python 3.12+. In the project root:

```sh
npm --prefix frontend ci --ignore-scripts
npm --prefix frontend run build
python -m venv .venv
# Activate .venv using the command for your shell.
python -m pip install -r backend/requirements.txt
python -m uvicorn backend.app.main:app --host 127.0.0.1 --port 8080 --no-access-log
```

For frontend development run `npm --prefix frontend run dev` with the backend on port 8080. Vite proxies local API requests.

```sh
npm --prefix frontend test
python -m unittest discover -s backend/tests
```

To run the browser tests, install the Playwright browser with `npx playwright install chromium` from `frontend/`, or set `WORKBENCH_BROWSER` to a local Chromium executable. Set `WORKBENCH_DATABASE` to a **disposable** path before starting the test service. Run `npx playwright test` from `frontend/` and set `WORKBENCH_TEST_URL` to override the default URL.

## Deployment and security notes

Use `.env.example` for the port, allowed hosts, and request limit. For intentional LAN access, bind to a specific LAN address and add that address or hostname to `WORKBENCH_ALLOWED_HOSTS`. LAN users share one local database and settings. The app has no authentication or native TLS. Use an authenticated TLS reverse proxy or isolated network for shared access, and keep the service off the public internet. HTTPS termination requires an explicit Compose command override to replace `--no-proxy-headers` with `--proxy-headers --forwarded-allow-ips <proxy-address>`. Preserve the original Host and restrict the allowlist to the proxy address.

SQLite does not provide application-level encryption. Entry deletion does not guarantee forensic erasure. Clearing an editor does not erase undo buffers, browser memory, clipboard contents, or downloaded files. See [security notes](SECURITY.md), [architecture](docs/architecture.md), and [dependency review](docs/dependency-review.md).
