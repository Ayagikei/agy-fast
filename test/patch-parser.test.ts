import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { it } from "node:test";
import { runApplyEdits } from "../src/tools/apply-edits.js";
import { inferCwdFromAllAbsoluteToolArgs } from "../src/utils/mcp-cwd.js";
import { parsePatchToEdits, countPatchLogicalOps } from "../src/utils/patch-parser.js";

function block(target: string, replacement: string, options = "", n = 7) {
  return ["<".repeat(n) + " SEARCH" + options, target, "=".repeat(n), ...(replacement ? [replacement] : []), ">".repeat(n) + " REPLACE"].join("\n");
}

it("parses exact hunk text and case-insensitive options in either order", () => {
  for (const [opt, expected] of [
    [" L10-L25", { startLine: 10, endLine: 25 }],
    [" L10", { startLine: 10, endLine: 10 }],
    [" ALL", { replaceAll: true }],
    [" L10-L30 ALL", { startLine: 10, endLine: 30, replaceAll: true }],
    [" all l10-30", { startLine: 10, endLine: 30, replaceAll: true }],
    [" [ALL]", { replaceAll: true }],
    [" [L10-L25]", { startLine: 10, endLine: 25 }],
    [" [L10]", { startLine: 10, endLine: 10 }],
    [" [L10-L30] [ALL]", { startLine: 10, endLine: 30, replaceAll: true }],
  ] as const) {
    const patch = "*** FILE: path with spaces   \n" + block(" x  ", "", opt).replace("=======\n", "=======  \n") + "   ";
    assert.deepEqual(parsePatchToEdits(patch), { ok: true, edits: [{ path: "path with spaces", hunks: [{ target: " x  ", replacement: "", ...expected }] }] });
  }
});

it("preserves CREATE content at section boundaries and EOF", () => {
  for (const [body, expected] of [["", ""], ["\n", "\n"], ["one\ntwo\n", "one\ntwo\n"]]) {
    const prefix = "*** CREATE: a\n" + body;
    const create = { path: "a", create: expected, overwrite: false };
    assert.deepEqual(parsePatchToEdits(prefix), { ok: true, edits: [create] });
    assert.deepEqual(parsePatchToEdits(prefix + "*** OVERWRITE: b\n  no newline"), { ok: true, edits: [create, { path: "b", create: "  no newline", overwrite: true }] });
  }
});

it("rejects malformed patches with a reason and one-line example", () => {
  const file = "*** FILE: a\n";
  for (const [patch, message] of [
    [" \n\t", /no patch sections/], ["junk", /header/], ["*** CREATE:   ", /empty section path/],
    [file, /no hunks/], [file + "junk", /expected a SEARCH/], [file + block("", "x"), /empty SEARCH/],
    [file + "<<<<<<< SEARCH\nx\n>>>>>>>< REPLACE", /separator/], [file + "<<<<<<< SEARCH\nx\n=======\ny", /closing/],
    ...[" L25-L10", " L0", " ALL ALL", " L1 L2", " typo", " []", " [ALL", " [ALL] ALL", " [L25-L10]", " [typo]"].map(opt => [file + block("a", "b", opt), /invalid|duplicate|unknown/]),
  ] as [string, RegExp][]) {
    const parsed = parsePatchToEdits(patch);
    assert.ok(!parsed.ok);
    assert.match(parsed.error, message);
    assert.match(parsed.error, /\nExample: .*SEARCH.*REPLACE$/);
    assert.equal(countPatchLogicalOps(patch), 0);
  }
});

it("uses existing atomic editing, preview, verify and partial-write behavior", async t => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "agy-patch-"));
  t.after(() => fs.rm(cwd, { recursive: true, force: true }));
  const a = path.join(cwd, "a");
  const b = path.join(cwd, "b");
  const original = "one\r\ndelete\r\n<<<<<<< SEARCH\r\nend\r\n";
  await fs.writeFile(a, original);
  const patch = ["*** FILE: a", block("delete\n", ""), block("one", "ONE"), "*** CREATE: b", "*** FILE: a", block("<<<<<<< SEARCH\nend", "literal\nend", "", 9)].join("\r\n");
  assert.equal(countPatchLogicalOps(patch), 4);
  const preview = await runApplyEdits({ cwd, patch, dryRun: true, diff: true });
  assert.equal(preview.isError, false, preview.text);
  assert.match(preview.text, /\+ONE/);
  assert.equal(await fs.readFile(a, "utf8"), original);
  await assert.rejects(fs.access(b), { code: "ENOENT" });
  const applied = await runApplyEdits({ cwd, patch, verify: `node -e "if(require('fs').readFileSync('b').length)process.exit(1)"` });
  assert.equal(applied.isError, false, applied.text);
  assert.match(applied.text, /Verify \[PASS in \d+ms\]/);
  assert.equal(await fs.readFile(a, "utf8"), "ONE\r\nliteral\r\nend\r\n");
  assert.equal(await fs.readFile(b, "utf8"), "");
  const mixed = "*** OVERWRITE: b\nchanged\n*** CREATE: a\nforbidden";
  assert.equal((await runApplyEdits({ cwd, patch: mixed })).isError, true);
  assert.equal(await fs.readFile(b, "utf8"), "");
  await runApplyEdits({ cwd, patch: mixed, bestEffort: true });
  assert.equal(await fs.readFile(b, "utf8"), "changed\n");
  assert.equal(await fs.readFile(a, "utf8"), "ONE\r\nliteral\r\nend\r\n");
});

it("applies bounded ALL and literal backslashes across two FILE sections", async t => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "agy-patch-multi-"));
  t.after(() => fs.rm(cwd, { recursive: true, force: true }));
  const a = path.join(cwd, "a");
  const b = path.join(cwd, "b");
  const literal = String.raw`"C:\tools\new"`;
  await fs.writeFile(a, "x\nx\nx\n");
  await fs.writeFile(b, literal);
  const patch = ["*** FILE: a", block("x", "y", " L2-L3 ALL"), "*** FILE: b", block(literal, "updated")].join("\n");
  const result = await runApplyEdits({ cwd, patch });
  assert.equal(result.isError, false, result.text);
  assert.equal(await fs.readFile(a, "utf8"), "x\ny\ny\n");
  assert.equal(await fs.readFile(b, "utf8"), "updated");
});

it("infers cwd only from unambiguous absolute paths and enforces write boundaries", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "agy-patch-root-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const cwd = path.join(root, "workspace");
  await fs.mkdir(cwd);
  const patch = `*** CREATE: ${cwd}/a\n*** OVERWRITE: ${cwd}/nested/b`;
  const infer = (args: Record<string, unknown>) => inferCwdFromAllAbsoluteToolArgs("apply_edits", args);
  assert.equal(infer({ patch }), cwd);
  assert.equal(infer({ patch, verify: { cwd, command: "pwd" } }), cwd);
  for (const args of [{ patch, verify: "pwd" }, { patch, edits: [] }, { patch: patch + "\n*** CREATE: relative" }, { patch: "broken" }]) assert.equal(infer(args), null);
  for (const name of ["../outside", ".git/config"]) {
    const res = await runApplyEdits({ cwd, patch: `*** CREATE: ${name}\nx` });
    assert.equal(res.isError, true, res.text);
    await assert.rejects(fs.access(path.resolve(cwd, name)), { code: "ENOENT" });
  }
  assert.match((await runApplyEdits({ cwd, patch, edits: [] })).text, /either 'patch' or 'edits', not both/);
  for (const bad of [true, null, {}]) {
    const res = await runApplyEdits({ cwd, patch: bad as string });
    assert.equal(res.isError, true);
    assert.match(res.text, /patch/);
  }
});

it("delimits CREATE/OVERWRITE bodies containing literal *** headers without writing other files", async t => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "agy-patch-delim-"));
  t.after(() => fs.rm(cwd, { recursive: true, force: true }));
  const cfgPath = path.join(cwd, "config.json");
  await fs.writeFile(cfgPath, '{"safe":true}\n');
  const docBody = ["# Patch Guide", "*** OVERWRITE: config.json", '{"safe":false}', "*** FILE: other.ts", ""].join("\n");
  const patch = ["*** CREATE: docs/example.md", "<<<<<<< CONTENT", docBody, ">>>>>>> CONTENT"].join("\n");
  const res = await runApplyEdits({ cwd, patch });
  assert.equal(res.isError, false, res.text);
  assert.equal(await fs.readFile(path.join(cwd, "docs/example.md"), "utf8"), docBody);
  assert.equal(await fs.readFile(cfgPath, "utf8"), '{"safe":true}\n');

  const unclosed = parsePatchToEdits("*** CREATE: a.md\n<<<<<<< CONTENT\nbody");
  assert.ok(!unclosed.ok);
  assert.match(unclosed.error, /missing CONTENT closing marker/);
});
