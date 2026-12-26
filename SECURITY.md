# Security Policy

## Security & Privacy Guarantees

**ExtDiet** (`himanvic.ext-diet`) is engineered to be strictly local-first and zero-trust:

- **Zero Runtime Dependencies:** `"dependencies": {}` — relies solely on the VS Code API and Node.js built-ins.
- **Zero Telemetry & Zero Network Calls:** No analytics, no outbound HTTP requests, and no remote endpoints.
- **Safe CLI Command Generation:** Copied `--disable-extension` commands strictly validate extension IDs and reject shell metacharacters.
- **Escaped Markdown & Tooltips:** Extension names and metadata are escaped before rendering inside `vscode.MarkdownString` tooltips and Markdown exports.
- **Salted Local Workspace Digests:** Workspace folder URIs are stored locally only as truncated 8-character salted `SHA-256` hashes; raw folder paths never appear in `usage-db.json` or exported reports.

## Reporting a Vulnerability

If you discover a security issue, please report it privately via GitHub Security Advisories or open an issue at:

https://github.com/himanvic/ext-diet/issues
