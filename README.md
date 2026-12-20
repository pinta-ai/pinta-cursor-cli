# @pinta-ai/pinta-cursor-cli

Masking is done by the Pinta manager. If you point the OTLP endpoint somewhere else without the manager, the original text is sent as-is.

Pinta AI's native hook adapter for Cursor IDE and Cursor CLI.

The adapter receives Cursor `preToolUse` events on stdin, asks the local Pinta
manager to evaluate the exact OTLP span that will be recorded, and returns
Cursor's native `allow` or `deny` response. A denied action also exits with code
2, as required by Cursor's blocking hook contract.

## Coverage

- Native Cursor tools such as Shell, Read, Write, Delete, Grep, and Task are
  evaluated before execution.
- `MCP:*` tools are intentionally excluded from the native hook matcher because
  Pinta's existing `mcp-logger` wrapper already evaluates those calls.
- Guard or network failures fail open so an unavailable Pinta service does not
  stop local development.
- Cursor cloud agents are not covered by the user-level
  `~/.cursor/hooks.json`; cloud coverage requires a project, team, or enterprise
  hook policy.

## Installation

`pinta-manager` installs the package and merges the managed hook entry into
`~/.cursor/hooks.json`. The manager preserves user-owned hooks and writes runtime
configuration to `~/.cursor/pinta-cursor-cli.env`.

The package's hook template is at `hooks/hooks.template.json`.

### Manager-managed on-premises and air-gapped installations

The default and explicit `saas` profiles keep the hosted retry queue. For
`onprem` or `airgap`, use a compatible Manager and an approved adapter together.
Manager verifies the `no-retry-v1` capability before registering the hook. A
deployment variable alone is not a site installation.

The site hook checks the Manager-supplied command, private settings, installation
marker and live login. It sends only the current event to that local Manager.
It does not follow redirects, fall back to an inherited exporter, or open, replay
or delete an adapter retry file. Manager may retry **protected** data it has
accepted. A rejected or unconfirmed event can be lost; an `allow` response is
not a delivery receipt. A `deny` response still blocks the action even if the
Manager handoff is unconfirmed.

Stop both Cursor clients before upgrading or rolling back. Earlier versions can
leave original input in `failed-spans.jsonl` or replay previous records. Keep
historical files private for separate review. Do not copy them into another
installation or run an older hook to drain them.

## Stage candidates

`0.1.2-pta1010.1` bundles Core `0.11.1-pta1010.1` to distinguish proved Fetch
credential modes and non-password CLI options from secrets, and to avoid
recognizing long `risk-...` URL paths as OpenAI keys. Actual passwords and
unknown consumers remain protected. The bundled parser's MIT notice is included.

Installation requires explicit compatible Stage approval in `pinta-catalog`.
Neither a GitHub release nor an npm dist-tag is a catalog approval. MCP calls
continue to use the separately versioned MCP Logger.

## Release distribution

The `publish.yml` tag workflow packs the tested build once. It first creates a
GitHub release (a prerelease for candidates), preserving the asset path used by
Manager. Stable tags also publish those bytes publicly to npm `latest`.
Prereleases stay GitHub-only until the repository Actions variable
`CURSOR_NPM_PRERELEASES` is set to `true`; then `*-skax.*` goes to `skax` and
other candidates to `next`. A retry verifies the exact version and archive
digest at each destination. It never replaces an asset or retags an existing
npm version. Investigate any mismatch rather than overwriting it.

### One-time npm setup

1. An authorized `@pinta-ai` maintainer must check package ownership and public
   access. If the package is new, use the **approved stable release tarball**
   for its first public `latest` after release approval. Verify its SHA-256
   against `pinta-catalog` first. Do not rebuild it from `main`, publish a
   candidate as `latest`, or reissue old git tags.
2. In [npm trusted publishing](https://docs.npmjs.com/trusted-publishers/),
   authorize GitHub Actions `pinta-ai/pinta-cursor-cli`, workflow `publish.yml`,
   with direct `npm publish` permission. Do this just before the first approved
   run (new configurations must publish within two days). No npm token is needed
   in Actions. Enable `CURSOR_NPM_PRERELEASES` when ready.
3. Verify the public npm download against the GitHub asset before using its URL
   for a **new** catalog version. Keep published manifests unchanged.
