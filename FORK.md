# Ayagikei/agy-fast Fork Customizations

Based on upstream `INK-Q/agy-fast` `v0.3.5` (`190a352`), tailored for Antigravity Desktop (`hub-2.39.0+`) / CLI on macOS (Apple Silicon + `nvm`) and KMP / Android / iOS mobile development.

## Key Changes Over Upstream `v0.3.5`

1. **Default `lazy` MCP tool loading (fixes upstream #185) + flat `patch` DSL for `apply_edits`**
   - Removed `"tools": { ... "eager": true }` from `mcp_config.json` and changed installer default `toolLoading` to `"lazy"` (`--tool-loading eager` remains supported).
   - Prevents Antigravity Desktop / ACP `1.5.25+` from hiding or disabling `batch_search`, `apply_edits`, and `run_checks`.
   - Added a top-level plain-text `patch` parameter to `apply_edits` (`*** FILE: <path>` with `<<<<<<< SEARCH [L10-L25] [ALL] / ======= / >>>>>>> REPLACE` blocks, plus `*** CREATE:` / `*** OVERWRITE:`), eliminating `call_mcp_tool` nested-array serialization corruption (`edits: [null, ...]`) without JSON-in-JSON double-escaping token bloat while preserving 100% backward compatibility with `edits`.
2. **Pinned absolute `node` executable + POSIX `hooks.json` fallback (fixes upstream #193)**
   - Copied installs pin the resolved absolute `node` binary into `mcp_config.json` and wrap POSIX `hooks.json` `SessionStart` with a pinned-first + Homebrew/`nvm` fallback chain so GUI / non-interactive shells never fail with `node: command not found`.
3. **`batch_search` schema ergonomics & `run_checks` scope tightening (addresses upstream #184 / #187)**
   - Clarified `outputMode (not type)` upfront, added per-query `cwd` alias for `path`, and removed the hard JSON Schema `maximum` on `contextLines` (runtime soft-clamps to `0..20`).
   - Narrowed `run_checks` to tests/builds/lints/pass-fail checks and directed parallel full-stdout CLI queries to `parallel run_command`.
4. **Prevent blind `1-800` dumps on unknown/large files (addresses upstream #194)**
   - Updated `rules/AGENTS.md` so whole-file `read_file` applies only to **known** `<=800`-line files; unknown-length or large files route to `batch_search` (`symbol`/`enclosing`) or `quick_outline(mode: "skeleton")` first.
   - Aligned Rule 3 with mobile UI pixel-accurate visual checks and slimmed non-essential boilerplate.
5. **KMP / Kotlin / Swift specializations**
   - Added `DerivedData`, `Pods`, `.swiftpm`, `.kotlin`, `.cxx`, `xcuserdata` to `DEFAULT_IGNORE_DIRS`.
   - Strengthened `src/tools/outliners/c-like.ts` for Kotlin (`object`, `data object`, `companion object`, `fun interface`, `value`/`inline`/`annotation`/`expect`/`actual`/`inner`) and Swift (`actor`, `extension`, `class func`, `init`/`deinit`), and exposed `Kotlin/Swift` in `quick_outline` / `read_slices` descriptions.

## Syncing With Upstream

```bash
git fetch upstream
git log --oneline main..upstream/main
```

When upstream releases `v0.3.6` with #185 / #187 / #193 / #194 merged, rebase or merge `upstream/main` and drop any superseded fork patches cleanly.
