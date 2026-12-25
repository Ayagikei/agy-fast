import type { EditHunk, FileEdit } from "../tools/apply-edits.js";

const header = /^\*\*\* (FILE|CREATE|OVERWRITE):(?:[ \t]+(.*))?$/;
const opening = /^(<{7,}) SEARCH(?:\s+(.*))?$/;
const contentOpening = /^(<{7,}) CONTENT$/;
const strayRawContentMarker = /^(?:<{7,} SEARCH(?:\s+.*)?|>{7,} (?:REPLACE|CONTENT))$/;
const example = String.raw`Example: *** FILE: p\n<<<<<<< SEARCH\nold\n=======\nnew\n>>>>>>> REPLACE`;

type PatchResult = { ok: true; edits: FileEdit[] } | { ok: false; error: string };

export function parsePatchToEdits(patch: string): PatchResult {
  const lines = patch.replace(/\r\n/g, "\n").split("\n");
  const edits: FileEdit[] = [];
  let i = 0;
  const markerLine = () => lines[i]!.trimEnd();
  const fail = (reason: string, lineNum?: number): PatchResult => ({
    ok: false,
    error: `Usage error (invalid patch syntax from caller, not a plugin failure; 0 files modified — fix the patch text and retry): patch line ${lineNum ?? Math.min(i + 1, lines.length)}: ${reason}.\n${example}`,
  });
  while (i < lines.length) {
    if (!markerLine()) { i++; continue; }
    const section = header.exec(markerLine());
    if (!section) return fail("expected a FILE, CREATE or OVERWRITE header");
    const path = section[2]?.trimEnd();
    if (!path) return fail("empty section path");
    i++;
    if (section[1] !== "FILE") {
      const contentMatch = i < lines.length ? contentOpening.exec(markerLine()) : null;
      if (contentMatch) {
        const closing = ">".repeat(contentMatch[1]!.length) + " CONTENT";
        const start = ++i;
        while (i < lines.length && markerLine() !== closing) i++;
        if (i === lines.length) return fail("missing CONTENT closing marker");
        edits.push({ path, create: lines.slice(start, i).join("\n"), overwrite: section[1] === "OVERWRITE" });
        i++;
        continue;
      }
      const start = i;
      while (i < lines.length && !header.test(markerLine())) {
        const line = markerLine();
        if (strayRawContentMarker.test(line)) {
          return fail(
            `unexpected patch marker '${line}' inside ${section[1]} section (${section[1]} takes raw content with no REPLACE footer; wrap literal markers in <<<<<<< CONTENT ... >>>>>>> CONTENT)`,
          );
        }
        i++;
      }
      const newline = i < lines.length && i > start ? "\n" : "";
      edits.push({ path, create: lines.slice(start, i).join("\n") + newline, overwrite: section[1] === "OVERWRITE" });
      continue;
    }
    const hunks: EditHunk[] = [];
    while (i < lines.length && !header.test(markerLine())) {
      if (!markerLine()) { i++; continue; }
      const match = opening.exec(markerLine());
      if (!match) return fail("expected a SEARCH block");
      const options: Pick<EditHunk, "startLine" | "endLine" | "replaceAll"> = {};
      for (const rawToken of match[2]?.split(/\s+/) ?? []) {
        const token = rawToken.length >= 2 && rawToken.startsWith("[") && rawToken.endsWith("]")
          ? rawToken.slice(1, -1)
          : rawToken;
        if (/^all$/i.test(token)) {
          if (options.replaceAll) return fail("duplicate ALL option");
          options.replaceAll = true;
        } else {
          const range = /^L(\d+)(?:-L?(\d+))?$/i.exec(token);
          if (!range) return fail(`unknown SEARCH option '${rawToken}'`);
          if (options.startLine !== undefined) return fail("duplicate line range");
          options.startLine = Number(range[1]);
          options.endLine = Number(range[2] ?? range[1]);
          if (options.startLine < 1 || options.endLine < options.startLine) return fail(`invalid line range '${rawToken}'`);
        }
      }
      const separator = "=".repeat(match[1]!.length);
      const closing = ">".repeat(match[1]!.length) + " REPLACE";
      const start = ++i;
      while (i < lines.length && markerLine() !== separator) {
        if (markerLine() === closing || opening.exec(markerLine())?.[1] === match[1]) return fail("missing SEARCH separator");
        i++;
      }
      if (i === lines.length) return fail("missing SEARCH separator");
      const target = lines.slice(start, i).join("\n");
      if (!target) return fail("empty SEARCH block");
      const middle = ++i;
      let mergedClosingLine: number | undefined;
      let strayHeaderLine: number | undefined;
      let ambiguousSepLine: number | undefined;
      while (i < lines.length && markerLine() !== closing) {
        const cur = markerLine();
        if (opening.exec(cur)?.[1] === match[1]) {
          if (mergedClosingLine !== undefined) {
            return fail("missing newline after REPLACE closing marker", mergedClosingLine);
          }
          if (strayHeaderLine !== undefined) {
            return fail("missing REPLACE closing marker before next section header", strayHeaderLine);
          }
          return fail("missing REPLACE closing marker");
        }
        if (mergedClosingLine === undefined && cur.startsWith(closing)) {
          mergedClosingLine = i + 1;
        } else if (strayHeaderLine === undefined && header.test(cur)) {
          strayHeaderLine = i + 1;
        } else if (ambiguousSepLine === undefined && cur === separator) {
          ambiguousSepLine = i + 1;
        }
        i++;
      }
      if (i === lines.length) {
        if (mergedClosingLine !== undefined) {
          return fail("missing newline after REPLACE closing marker", mergedClosingLine);
        }
        if (strayHeaderLine !== undefined) {
          return fail("missing REPLACE closing marker before next section header", strayHeaderLine);
        }
        return fail("missing REPLACE closing marker");
      }
      if (ambiguousSepLine !== undefined) {
        const nextLen = match[1]!.length + 1;
        return fail(
          `ambiguous '${separator}' separator inside SEARCH/REPLACE block (content contains a literal '${separator}', e.g. Git conflict markers; retry with ${nextLen}+ delimiter chars such as ${"<".repeat(nextLen)} SEARCH / ${"=".repeat(nextLen)} / ${">".repeat(nextLen)} REPLACE)`,
          ambiguousSepLine,
        );
      }
      hunks.push({ target, replacement: lines.slice(middle, i).join("\n"), ...options });
      i++;
    }
    if (!hunks.length) return fail(`FILE section '${path}' has no hunks`);
    edits.push({ path, hunks });
  }
  return edits.length ? { ok: true, edits } : fail("no patch sections");
}

export function countPatchLogicalOps(patch: string): number {
  if (typeof patch !== "string") return 0;
  const result = parsePatchToEdits(patch);
  return result.ok ? result.edits.reduce((sum, edit) => sum + (edit.hunks?.length ?? 1), 0) : 0;
}
