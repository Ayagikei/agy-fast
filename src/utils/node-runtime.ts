import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export function resolvePinnedNodePath(env = process.env) {
  const isSupportedNode = (candidate: string) => {
    if (!path.isAbsolute(candidate)) return false;
    const probe = spawnSync(candidate, ["--version"], { encoding: "utf8" });
    return probe.status === 0 && Number(/^v(\d+)\./.exec(probe.stdout)?.[1]) >= 20;
  };
  const override = env.AGY_FAST_NODE_PATH?.trim();
  if (override === "node") return override;
  if (override) {
    if (isSupportedNode(override)) return override;
    throw new Error("AGY_FAST_NODE_PATH must be 'node' or an absolute Node >=20 executable");
  }
  const real = fs.realpathSync(process.execPath);
  const volatile = (p: string) => p.startsWith(os.tmpdir() + path.sep) || /[/\\]fnm_multishells[/\\]/.test(p);
  const candidates = ["/opt/homebrew/bin/node", "/opt/homebrew/opt/node@24/bin/node", "/usr/local/bin/node",
    process.execPath, ...(env.PATH || "").split(path.delimiter).filter(dir => path.isAbsolute(dir))
      .map(dir => path.join(dir, process.platform === "win32" ? "node.exe" : "node"))];
  // Prefer a stable alias for the running binary over an unrelated PATH installation.
  for (const candidate of candidates) {
    try {
      if (!volatile(candidate) && fs.realpathSync(candidate) === real) return candidate;
    } catch { /* Not installed at this location. */ }
  }
  if (!volatile(real)) return real;
  return candidates.find(p => !volatile(p) && isSupportedNode(p)) ?? real;
}

export function pinSessionStart(hooks: unknown, node: string): boolean {
  const hook = (hooks as { "agy-fast-snapshot"?: { SessionStart?: { command?: string }[] } } | null)?.["agy-fast-snapshot"]?.SessionStart?.[0];
  const command = hook?.command;
  if (!hook || typeof command !== "string" || process.platform === "win32") return false;
  const marker = '; exec "$n" -e ';
  const loader = command.startsWith("node -e ") ? command.slice(8)
    : command.startsWith("n=") && command.includes(marker) ? command.slice(command.lastIndexOf(marker) + marker.length) : null;
  if (!loader) return false;
  const pinned = node === "node" ? "" : node.replaceAll("'", "'\\''");
  const wrapped = [
    `n='${pinned}'`,
    'if [ ! -x "$n" ]; then n=$(command -v node); fi',
    'for p in /opt/homebrew/bin/node /opt/homebrew/opt/node@24/bin/node /usr/local/bin/node; do [ -x "$n" ] && break; [ ! -x "$p" ] || n=$p; done',
    'if [ ! -x "$n" ]; then v=$(for p in "$HOME"/.nvm/versions/node/*/bin/node; do [ -x "$p" ] || continue; v=${p%/bin/node}; printf "%s\\n" "${v##*/}"; done | sort -t. -k1.2,1n -k2,2n -k3,3n | tail -n 1); n="$HOME/.nvm/versions/node/$v/bin/node"; fi',
    '[ -x "$n" ] || { printf "{}"; exit 0; }',
  ].join('; ') + marker + loader;
  if (command === wrapped) return false;
  hook.command = wrapped;
  return true;
}
