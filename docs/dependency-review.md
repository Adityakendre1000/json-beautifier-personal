# Dependency review

Production JavaScript dependencies are pinned in [the npm lockfile](../frontend/package-lock.json). Python runtime packages, including transitives, are pinned in [requirements.txt](../backend/requirements.txt). Build installs disable npm lifecycle scripts and use Python binary wheels. The runtime contains the browser bundle and Python packages. CycloneDX generation succeeded for the installed Windows npm graph with 36 components.

| Direct dependency | License | Purpose and selection |
| --- | --- | --- |
| CodeMirror 6 scoped packages | MIT | The maintained editor packages supply language, highlighting, state, view, search, history, and diagnostics. Browser text inputs do not provide these editing features. |
| `@lezer/highlight` | MIT | CodeMirror token categories used by the local editor theme. |
| `yaml` 2.9.1 | ISC | The Eemeli YAML parser provides a syntax tree with source scalars and no npm runtime dependencies. Conversion restricts aliases, tags, depth, and output sizes. |
| Vite 8.4.5 | MIT | Build-time bundling of static ES modules, CSS, and the worker. |
| Playwright Test 1.66.1 | Apache-2.0 | Development-only browser automation. |
| FastAPI 0.168.4 | MIT | Same-origin API validation and routing. Automatic telemetry configuration and instrumentation are disabled. Its transitive OpenTelemetry API interface ships without an SDK or exporter. |
| Pydantic 2.14.4 | MIT | Strict request schemas and bounds. |
| Uvicorn 0.58.0 | BSD-3-Clause | Single-process ASGI server. |

Package metadata and source are available from the [CodeMirror project](https://codemirror.net/), [YAML package](https://www.npmjs.com/package/yaml), [Vite package](https://www.npmjs.com/package/vite), [Playwright package](https://www.npmjs.com/package/@playwright/test), [FastAPI](https://pypi.org/project/fastapi/), [Pydantic](https://pypi.org/project/pydantic/), and [Uvicorn](https://pypi.org/project/uvicorn/).

The npm registry audit returned zero advisories for the locked graph, including development dependencies. PyPI and OSV reported zero known vulnerabilities for the final Python runtime pins. Review also identified an upstream FastAPI advisory missed by the initial Python query. The final pin exceeds the fixed version. [FastAPI upstream advisory](https://github.com/fastapi/fastapi/security/advisories/GHSA-f56c-v883-vx8r)

Docker and container scanning were unavailable in the implementation environment. Base image contents were outside the package advisory checks. Repeat the checks and scan the actual image before release.

```sh
npm --prefix frontend audit
pip-audit --disable-pip --no-deps -r backend/requirements.txt
npm --prefix frontend sbom --sbom-format cyclonedx > frontend-sbom.json
docker scout cves json-workbench:latest
```
