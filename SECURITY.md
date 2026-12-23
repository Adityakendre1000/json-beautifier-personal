# Security

Report security findings privately to the repository owner. Use synthetic inputs for reports and leave credentials, tokens, and document contents out of diagnostics.

JSON Workbench serves a single local workspace. Keep the default loopback binding unless an authenticated trusted deployment is configured. All clients reaching the same service share its history and settings. The container runs without root privileges, with capabilities dropped and a read-only root filesystem. The SQLite volume remains writable.

The server restricts Host and Origin, applies request limits, and uses a same-origin policy with a CSP. CodeMirror requires inline styles for generated editor layouts. User documents are rendered as text. The worker limits processing time and does not evaluate scripts from documents or queries. YAML explicit tags and aliases are rejected, and CSV export provides spreadsheet formula protection.

Privacy mode disables history saving and access to saved payloads. Clearing history remains available. UI preferences can use browser storage. Existing SQLite files, backups, and clipboard contents are outside the privacy toggle. Use disk encryption if you need protection for files at rest. SQLite deletion does not guarantee forensic erasure.

Run the registry advisory checks in [the dependency review](docs/dependency-review.md) before shipping a new image.
