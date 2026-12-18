#!/usr/bin/env node
"use strict";

// Fills the optional install metadata in games-catalogue.json and
// apps-catalogue.json from each entry's zip:
//
//   sha256      SHA-256 of the zip
//   sizeBytes   size of the zip in bytes
//   launchExe   the exe inside the zip, when there is exactly one obvious one
//   exeSha256   SHA-256 of that exe
//
// It also warns when "version" doesn't match the <id>-v<version> release tag
// in zipUrl. Existing launchExe values are kept (and checked against the zip).
// No field is ever removed, and the files are edited as text so their
// formatting and field order stay exactly as they were.
//
// Usage:
//   node scripts/fill-catalogue-metadata.js [--dry-run] [--only <id>]...
//
// No dependencies: only Node's built-in modules.

const fs = require("fs");
const os = require("os");
const path = require("path");
const https = require("https");
const crypto = require("crypto");
const zlib = require("zlib");

const ROOT = path.resolve(__dirname, "..");
const CATALOGUES = [
  { file: "games-catalogue.json", key: "games" },
  { file: "apps-catalogue.json", key: "apps" },
];
// The order new fields are written in, right after zipUrl.
const FIELD_ORDER = ["zipUrl", "sha256", "sizeBytes", "launchExe", "exeSha256"];
// Exes shipped next to the real one that are never what the player launches.
const HELPER_EXE = [
  /^unitycrashhandler(32|64)?\.exe$/i,
  /^crashreportclient\.exe$/i,
  /^unins\d*\.exe$/i,
  /^vc_?redist.*\.exe$/i,
  /^dxsetup\.exe$/i,
  /^dxwebsetup\.exe$/i,
  /^ue4prereqsetup.*\.exe$/i,
  /^uepreReqsetup.*\.exe$/i,
  /^notification_helper\.exe$/i,
  /crashpad_handler\.exe$/i,
  /^python(w)?\.exe$/i,
];

// ---------------------------------------------------------------- arguments

function parseArgs(argv) {
  const opts = { dryRun: false, only: new Set() };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--dry-run") opts.dryRun = true;
    else if (arg === "--only") {
      const id = argv[++i];
      if (!id) throw new Error("--only needs an id");
      opts.only.add(id);
    } else if (arg.startsWith("--only=")) opts.only.add(arg.slice(7));
    else if (arg === "--help" || arg === "-h") {
      console.log("Usage: node scripts/fill-catalogue-metadata.js [--dry-run] [--only <id>]...");
      process.exit(0);
    } else throw new Error(`Unknown argument: ${arg}`);
  }
  return opts;
}

// ---------------------------------------------------------------- download

function download(url, destPath, redirectsLeft = 10) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { "User-Agent": "nexus-catalogue-metadata" } }, (res) => {
      const { statusCode, headers } = res;
      if (statusCode >= 300 && statusCode < 400 && headers.location) {
        res.resume();
        if (redirectsLeft <= 0) return reject(new Error("Too many redirects"));
        const next = new URL(headers.location, url).toString();
        if (!next.startsWith("https://")) return reject(new Error(`Refusing non-https redirect: ${next}`));
        return resolve(download(next, destPath, redirectsLeft - 1));
      }
      if (statusCode !== 200) {
        res.resume();
        return reject(new Error(`HTTP ${statusCode}`));
      }
      const hash = crypto.createHash("sha256");
      let size = 0;
      const out = fs.createWriteStream(destPath);
      res.on("data", (chunk) => {
        hash.update(chunk);
        size += chunk.length;
      });
      res.on("error", reject);
      out.on("error", reject);
      out.on("finish", () => resolve({ sha256: hash.digest("hex"), sizeBytes: size }));
      res.pipe(out);
    });
    req.on("error", reject);
    req.setTimeout(120000, () => req.destroy(new Error("Download timed out")));
  });
}

// ---------------------------------------------------------------- zip reading

function readAt(fd, position, length) {
  const buf = Buffer.alloc(length);
  let done = 0;
  while (done < length) {
    const n = fs.readSync(fd, buf, done, length - done, position + done);
    if (n === 0) break;
    done += n;
  }
  return buf.subarray(0, done);
}

// Lists the zip's entries from its central directory (zip64 included).
function listZipEntries(zipPath) {
  const fd = fs.openSync(zipPath, "r");
  try {
    const fileSize = fs.fstatSync(fd).size;
    const tailLen = Math.min(fileSize, 22 + 0xffff + 20);
    const tail = readAt(fd, fileSize - tailLen, tailLen);
    let eocd = -1;
    for (let i = tail.length - 22; i >= 0; i--) {
      if (tail.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error("Not a zip (no end of central directory)");

    let count = tail.readUInt16LE(eocd + 10);
    let cdSize = tail.readUInt32LE(eocd + 12);
    let cdOffset = tail.readUInt32LE(eocd + 16);

    if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
      const locator = eocd - 20;
      if (locator < 0 || tail.readUInt32LE(locator) !== 0x07064b50) throw new Error("Zip64 locator missing");
      const z64Offset = Number(tail.readBigUInt64LE(locator + 8));
      const z64 = readAt(fd, z64Offset, 56);
      if (z64.readUInt32LE(0) !== 0x06064b50) throw new Error("Zip64 end record missing");
      count = Number(z64.readBigUInt64LE(32));
      cdSize = Number(z64.readBigUInt64LE(40));
      cdOffset = Number(z64.readBigUInt64LE(48));
    }

    const cd = readAt(fd, cdOffset, cdSize);
    const entries = [];
    let p = 0;
    for (let i = 0; i < count; i++) {
      if (cd.readUInt32LE(p) !== 0x02014b50) throw new Error("Bad central directory entry");
      const flags = cd.readUInt16LE(p + 8);
      const method = cd.readUInt16LE(p + 10);
      let compressedSize = cd.readUInt32LE(p + 20);
      let uncompressedSize = cd.readUInt32LE(p + 24);
      const nameLen = cd.readUInt16LE(p + 28);
      const extraLen = cd.readUInt16LE(p + 30);
      const commentLen = cd.readUInt16LE(p + 32);
      let localOffset = cd.readUInt32LE(p + 42);
      const nameBuf = cd.subarray(p + 46, p + 46 + nameLen);
      // Bit 11 means UTF-8; otherwise it is CP437, which matches ASCII names.
      const name = (flags & 0x800 ? nameBuf.toString("utf8") : nameBuf.toString("latin1")).replace(/\\/g, "/");
      const extra = cd.subarray(p + 46 + nameLen, p + 46 + nameLen + extraLen);
      for (let e = 0; e + 4 <= extra.length;) {
        const id = extra.readUInt16LE(e);
        const len = extra.readUInt16LE(e + 2);
        if (id === 0x0001) {
          let q = e + 4;
          if (uncompressedSize === 0xffffffff) { uncompressedSize = Number(extra.readBigUInt64LE(q)); q += 8; }
          if (compressedSize === 0xffffffff) { compressedSize = Number(extra.readBigUInt64LE(q)); q += 8; }
          if (localOffset === 0xffffffff) { localOffset = Number(extra.readBigUInt64LE(q)); q += 8; }
        }
        e += 4 + len;
      }
      entries.push({ name, flags, method, compressedSize, uncompressedSize, localOffset });
      p += 46 + nameLen + extraLen + commentLen;
    }
    return entries;
  } finally {
    fs.closeSync(fd);
  }
}

// SHA-256 of one file inside the zip, decompressing it as needed.
function hashZipEntry(zipPath, entry) {
  return new Promise((resolve, reject) => {
    if (entry.flags & 0x1) return reject(new Error(`${entry.name} is encrypted`));
    if (entry.method !== 0 && entry.method !== 8) return reject(new Error(`${entry.name} uses compression method ${entry.method}`));
    const fd = fs.openSync(zipPath, "r");
    let header;
    try {
      header = readAt(fd, entry.localOffset, 30);
    } finally {
      fs.closeSync(fd);
    }
    if (header.readUInt32LE(0) !== 0x04034b50) return reject(new Error(`Bad local header for ${entry.name}`));
    const dataStart = entry.localOffset + 30 + header.readUInt16LE(26) + header.readUInt16LE(28);
    const raw = fs.createReadStream(zipPath, { start: dataStart, end: dataStart + entry.compressedSize - 1 });
    const hash = crypto.createHash("sha256");
    let size = 0;
    const body = entry.method === 8 ? raw.pipe(zlib.createInflateRaw()) : raw;
    raw.on("error", reject);
    body.on("error", reject);
    body.on("data", (chunk) => { hash.update(chunk); size += chunk.length; });
    body.on("end", () => {
      if (size !== entry.uncompressedSize) return reject(new Error(`${entry.name}: got ${size} bytes, expected ${entry.uncompressedSize}`));
      resolve(hash.digest("hex"));
    });
  });
}

// The exe to launch: the exes at the shallowest depth, minus known helper
// exes. Returns { exe } when exactly one is left, else { ambiguous: [...] }.
function pickLaunchExe(exeNames) {
  if (!exeNames.length) return { none: true };
  const depth = (n) => n.split("/").length;
  const minDepth = Math.min(...exeNames.map(depth));
  const top = exeNames.filter((n) => depth(n) === minDepth);
  const candidates = top.filter((n) => !HELPER_EXE.some((re) => re.test(path.posix.basename(n))));
  if (candidates.length === 1) return { exe: candidates[0] };
  return { ambiguous: candidates.length ? candidates : top };
}

// ---------------------------------------------------------------- version tag

function checkVersionTag(entry) {
  let url;
  try { url = new URL(entry.zipUrl); } catch { return `zipUrl is not a valid URL`; }
  const m = url.hostname === "github.com" && url.pathname.match(/\/releases\/download\/([^/]+)\//);
  if (!m) return `zipUrl is not a GitHub release (${url.hostname}); version tag not checked`;
  const tag = decodeURIComponent(m[1]);
  const expected = `${entry.id}-v${entry.version}`;
  if (tag === expected) return null;
  const tm = tag.match(/^(.*)-v(\d[^/]*)$/);
  if (!tm) return `release tag "${tag}" doesn't look like <id>-v<version> (expected "${expected}")`;
  const problems = [];
  if (tm[1] !== entry.id) problems.push(`tag id "${tm[1]}" differs from id "${entry.id}"`);
  if (tm[2] !== String(entry.version)) problems.push(`tag version "${tm[2]}" differs from version "${entry.version}"`);
  return `release tag "${tag}": ${problems.join("; ")} (expected "${expected}")`;
}

// ---------------------------------------------------------------- text editing

// Finds the [start, end) offsets of each object in the top-level array named
// `key`, scanning the JSON text so the file can be edited in place.
function findEntrySpans(text, key) {
  const keyIdx = text.search(new RegExp(`"${key}"\\s*:\\s*\\[`));
  if (keyIdx < 0) throw new Error(`No "${key}" array`);
  let i = text.indexOf("[", keyIdx) + 1;
  const spans = [];
  let depth = 0;
  let start = -1;
  let inString = false;
  for (; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      if (c === "\\") i++;
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') inString = true;
    else if (c === "{" || c === "[") {
      if (depth === 0 && c === "{") start = i;
      depth++;
    } else if (c === "}" || c === "]") {
      if (depth === 0) break; // end of the array
      depth--;
      if (depth === 0 && c === "}") spans.push([start, i + 1]);
    }
  }
  return spans;
}

// Finds a top-level field of one entry object: returns the offsets of its
// value and of its whole line, or null. Only depth-1 keys are matched.
function findField(objText, field) {
  let depth = 0;
  let inString = false;
  let strStart = -1;
  for (let i = 0; i < objText.length; i++) {
    const c = objText[i];
    if (inString) {
      if (c === "\\") { i++; continue; }
      if (c === '"') {
        inString = false;
        if (depth === 1 && JSON.parse(objText.slice(strStart, i + 1)) === field) {
          const after = objText.slice(i + 1).match(/^\s*:\s*/);
          if (!after) continue;
          const valueStart = i + 1 + after[0].length;
          const valueEnd = valueStart + jsonValueLength(objText, valueStart);
          const lineStart = objText.lastIndexOf("\n", strStart) + 1;
          return { keyStart: strStart, valueStart, valueEnd, lineStart };
        }
      }
      continue;
    }
    if (c === '"') { inString = true; strStart = i; }
    else if (c === "{" || c === "[") depth++;
    else if (c === "}" || c === "]") depth--;
  }
  return null;
}

function jsonValueLength(text, start) {
  let depth = 0;
  let inString = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      if (c === "\\") i++;
      else if (c === '"') { inString = false; if (depth === 0) return i + 1 - start; }
      continue;
    }
    if (c === '"') inString = true;
    else if (c === "{" || c === "[") depth++;
    else if (c === "}" || c === "]") { depth--; if (depth === 0) return i + 1 - start; }
    else if (depth === 0 && (c === "," || c === "\n" || c === "\r")) return i - start;
  }
  return text.length - start;
}

// Sets field = value in one entry object's text: replaces the value if the
// field exists, otherwise adds a line after the nearest earlier field in
// FIELD_ORDER, with the same indentation.
function setField(objText, field, value) {
  const json = JSON.stringify(value);
  const existing = findField(objText, field);
  if (existing) return objText.slice(0, existing.valueStart) + json + objText.slice(existing.valueEnd);
  let anchor = null;
  for (let k = FIELD_ORDER.indexOf(field) - 1; k >= 0 && !anchor; k--) anchor = findField(objText, FIELD_ORDER[k]);
  if (!anchor) throw new Error(`Cannot place ${field}: no zipUrl in entry`);
  const indent = objText.slice(anchor.lineStart, anchor.keyStart).match(/^[ \t]*/)[0];
  const afterValue = objText.slice(anchor.valueEnd).match(/^\s*,/);
  if (afterValue) {
    const insertAt = anchor.valueEnd + afterValue[0].length;
    return objText.slice(0, insertAt) + `\n${indent}"${field}": ${json},` + objText.slice(insertAt);
  }
  // The anchor is the last field: give it a comma and add ours after it.
  return objText.slice(0, anchor.valueEnd) + `,\n${indent}"${field}": ${json}` + objText.slice(anchor.valueEnd);
}

// ---------------------------------------------------------------- per entry

async function inspectEntry(entry, tmpDir) {
  const zipPath = path.join(tmpDir, `${entry.id}.zip`);
  try {
    const { sha256, sizeBytes } = await download(entry.zipUrl, zipPath);
    const result = { sha256, sizeBytes, warnings: [], notes: [] };
    const files = listZipEntries(zipPath).filter((e) => !e.name.endsWith("/"));
    const exes = files.filter((e) => e.name.toLowerCase().endsWith(".exe"));
    result.exes = exes.map((e) => e.name);

    let exeEntry = null;
    const current = String(entry.launchExe || "").trim().replace(/\\/g, "/");
    if (current) {
      exeEntry = exes.find((e) => e.name.toLowerCase() === current.toLowerCase());
      if (!exeEntry) result.warnings.push(`launchExe "${current}" is not in the zip (exes: ${result.exes.join(", ") || "none"})`);
    } else {
      const pick = pickLaunchExe(result.exes);
      if (pick.none) result.warnings.push("zip contains no .exe");
      else if (pick.ambiguous) result.warnings.push(`launchExe not set: ${pick.ambiguous.length} candidate exes: ${pick.ambiguous.join(", ")}`);
      else {
        exeEntry = exes.find((e) => e.name === pick.exe);
        result.launchExe = pick.exe;
      }
    }
    if (exeEntry) {
      try {
        result.exeSha256 = await hashZipEntry(zipPath, exeEntry);
      } catch (err) {
        result.warnings.push(`could not hash ${exeEntry.name}: ${err.message}`);
      }
    }
    return result;
  } finally {
    fs.rmSync(zipPath, { force: true });
  }
}

// ---------------------------------------------------------------- main

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nexus-catalogue-"));
  const allWarnings = [];
  const seen = new Set();
  let changedEntries = 0;

  try {
    for (const { file, key } of CATALOGUES) {
      const filePath = path.join(ROOT, file);
      let text = fs.readFileSync(filePath, "utf8");
      const data = JSON.parse(text);
      const list = data[key] || [];
      const spans = findEntrySpans(text, key);
      if (spans.length !== list.length) throw new Error(`${file}: found ${spans.length} objects, expected ${list.length}`);

      // Edit from the last entry back so earlier offsets stay valid.
      const edits = [];
      for (let idx = 0; idx < list.length; idx++) {
        const entry = list[idx];
        seen.add(entry.id);
        if (opts.only.size && !opts.only.has(entry.id)) continue;
        const label = `${file.replace("-catalogue.json", "")}/${entry.id}`;
        const warn = (msg) => { allWarnings.push(`${label}: ${msg}`); console.log(`  ! ${msg}`); };

        console.log(`\n${label}`);
        const tagWarning = checkVersionTag(entry);
        if (tagWarning) warn(tagWarning);
        if (!/^https:\/\//.test(String(entry.zipUrl || ""))) { warn("zipUrl is missing or not https; skipped"); continue; }

        let info;
        try {
          info = await inspectEntry(entry, tmpDir);
        } catch (err) {
          warn(`download/inspect failed: ${err.message}`);
          continue;
        }
        info.warnings.forEach(warn);
        console.log(`  exes in zip: ${info.exes.join(", ") || "none"}`);

        const proposed = { sha256: info.sha256, sizeBytes: info.sizeBytes };
        if (info.launchExe) proposed.launchExe = info.launchExe;
        if (info.exeSha256) proposed.exeSha256 = info.exeSha256;

        const changes = [];
        for (const field of ["sha256", "sizeBytes", "launchExe", "exeSha256"]) {
          if (!(field in proposed)) continue;
          const before = entry[field];
          if (before === proposed[field]) continue;
          if (field === "sha256" && before && before !== proposed[field]) warn(`sha256 in catalogue (${before}) doesn't match the zip; replacing`);
          if (field === "exeSha256" && before && before !== proposed[field]) warn(`exeSha256 in catalogue (${before}) doesn't match the exe; replacing`);
          changes.push([field, before, proposed[field]]);
        }
        if (!changes.length) { console.log("  up to date"); continue; }
        changedEntries++;
        for (const [field, before, after] of changes) {
          console.log(`  ${field}: ${before === undefined ? "(missing)" : JSON.stringify(before)} -> ${JSON.stringify(after)}`);
        }
        edits.push({ span: spans[idx], changes });
      }

      for (const { span, changes } of edits.reverse()) {
        let obj = text.slice(span[0], span[1]);
        for (const [field, , after] of changes) obj = setField(obj, field, after);
        text = text.slice(0, span[0]) + obj + text.slice(span[1]);
      }
      if (edits.length) {
        JSON.parse(text); // must still be valid
        if (opts.dryRun) console.log(`\n[dry run] ${file}: ${edits.length} entr${edits.length === 1 ? "y" : "ies"} would change`);
        else {
          fs.writeFileSync(filePath, text);
          console.log(`\nWrote ${file} (${edits.length} entr${edits.length === 1 ? "y" : "ies"} changed)`);
        }
      }
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  for (const id of opts.only) if (!seen.has(id)) allWarnings.push(`--only ${id}: no entry with that id`);

  console.log(`\n${changedEntries} entr${changedEntries === 1 ? "y" : "ies"} ${opts.dryRun ? "would change" : "changed"}.`);
  if (allWarnings.length) {
    console.log(`\nWarnings (${allWarnings.length}):`);
    for (const w of allWarnings) console.log(`- ${w}`);
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err.stack || err.message);
    process.exit(1);
  });
}

module.exports = { listZipEntries, pickLaunchExe, checkVersionTag, findEntrySpans, setField };
