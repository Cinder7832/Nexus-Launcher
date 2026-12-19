"use strict";

// Downloads a release zip and reads what the catalogue needs from it: the
// zip's SHA-256 and size, the exes inside it, and the SHA-256 of the exe to
// launch. Shared by fill-catalogue-metadata.js and backfill-version-index.js.
//
// No dependencies: only Node's built-in modules.

const fs = require("fs");
const path = require("path");
const https = require("https");
const crypto = require("crypto");
const zlib = require("zlib");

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
      // A connection dropped mid-body ends the stream without an error.
      res.on("aborted", () => reject(new Error("Download was cut off")));
      out.on("error", reject);
      out.on("finish", () => {
        const expected = Number(headers["content-length"]);
        if (Number.isFinite(expected) && expected !== size) return reject(new Error(`Download was cut off (${size} of ${expected} bytes)`));
        resolve({ sha256: hash.digest("hex"), sizeBytes: size });
      });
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

// ---------------------------------------------------------------- inspect

// Downloads one zip to zipPath, reads its metadata, and deletes it again.
//
//   launchExe    the exe the catalogue already names: kept, and reported as a
//                warning when the zip doesn't contain it
//   fallbackExe  used only when the zip has several candidate exes and this
//                is one of them (an older build of an entry whose current
//                launchExe is known)
//
// Returns { sha256, sizeBytes, exes, launchExe?, exeSha256?, warnings }.
// launchExe is set only when it was picked here, not when it was passed in.
async function inspectZip({ url, zipPath, launchExe = "", fallbackExe = "" }) {
  try {
    const { sha256, sizeBytes } = await download(url, zipPath);
    const result = { sha256, sizeBytes, warnings: [] };
    const files = listZipEntries(zipPath).filter((e) => !e.name.endsWith("/"));
    const exes = files.filter((e) => e.name.toLowerCase().endsWith(".exe"));
    result.exes = exes.map((e) => e.name);

    const clean = (value) => String(value || "").trim().replace(/\\/g, "/");
    const byName = (name) => exes.find((e) => e.name.toLowerCase() === name.toLowerCase());
    let exeEntry = null;
    const current = clean(launchExe);
    if (current) {
      exeEntry = byName(current);
      if (!exeEntry) result.warnings.push(`launchExe "${current}" is not in the zip (exes: ${result.exes.join(", ") || "none"})`);
    } else {
      const pick = pickLaunchExe(result.exes);
      const fallback = clean(fallbackExe);
      if (pick.none) result.warnings.push("zip contains no .exe");
      else if (pick.exe) {
        exeEntry = exes.find((e) => e.name === pick.exe);
        result.launchExe = pick.exe;
      } else if (fallback && pick.ambiguous.some((n) => n.toLowerCase() === fallback.toLowerCase())) {
        exeEntry = byName(fallback);
        result.launchExe = exeEntry.name;
      } else result.warnings.push(`launchExe not set: ${pick.ambiguous.length} candidate exes: ${pick.ambiguous.join(", ")}`);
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

module.exports = { download, listZipEntries, hashZipEntry, pickLaunchExe, inspectZip };
