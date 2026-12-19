"use strict";

// The versions index: versions/<id>.json lists every build of one game or app
// that players can install, newest first. A file exists only for entries with
// more than one build, and those catalogue entries point at it with
// "versionsUrl".
//
//   { "schema": 1, "id": "<id>", "versions": [
//     { "version", "date", "zipUrl", "sha256", "sizeBytes", "launchExe",
//       "exeSha256", "status": "active" | "withdrawn", "statusReason" } ] }
//
// The order in the file is the order the launcher shows. Nothing here sorts
// an existing file by parsing version strings.
//
// Shared by fill-catalogue-metadata.js and backfill-version-index.js.

const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");
const { ROOT } = require("./catalogue-text");

const SCHEMA = 1;
const VERSIONS_DIR = path.join(ROOT, "versions");
const RAW_BASE = "https://raw.githubusercontent.com/Cinder7832/Nexus-Launcher/main";
const STATUSES = ["active", "withdrawn"];

const isHttps = (value) => /^https:\/\/\S+$/.test(String(value || ""));
const isSha256 = (value) => /^[0-9a-f]{64}$/.test(String(value || ""));
const isSize = (value) => Number.isInteger(value) && value > 0;
const isDate = (value) => /^\d{4}-\d{2}-\d{2}$/.test(String(value || ""));
const isSafeId = (value) => /^[a-z0-9][a-z0-9-]*$/.test(String(value || ""));

function versionsFilePath(id) {
  if (!isSafeId(id)) throw new Error(`"${id}" cannot be used as a versions file name`);
  return path.join(VERSIONS_DIR, `${id}.json`);
}

function versionsUrlFor(id) {
  return `${RAW_BASE}/versions/${id}.json`;
}

// One version record with its fields in the order the file is written in.
function normalizeVersion(record) {
  const out = {
    version: String(record.version),
    date: isDate(record.date) ? record.date : "",
    zipUrl: record.zipUrl,
    sha256: record.sha256,
    sizeBytes: record.sizeBytes,
  };
  if (record.launchExe) out.launchExe = record.launchExe;
  if (record.exeSha256) out.exeSha256 = record.exeSha256;
  out.status = STATUSES.includes(record.status) ? record.status : "active";
  out.statusReason = typeof record.statusReason === "string" ? record.statusReason : "";
  return out;
}

// The parsed file, or null when there is none. A file that isn't valid JSON
// throws: it must be fixed by hand, never overwritten.
function readVersionsFile(id) {
  const filePath = versionsFilePath(id);
  if (!fs.existsSync(filePath)) return null;
  const data = JSON.parse(fs.readFileSync(filePath, "utf8"));
  if (!data || !Array.isArray(data.versions)) throw new Error(`versions/${id}.json has no "versions" array`);
  return data;
}

function serializeVersionsFile(id, versions) {
  return `${JSON.stringify({ schema: SCHEMA, id, versions: versions.map(normalizeVersion) }, null, 2)}\n`;
}

// Writes versions/<id>.json and returns whether its content changed. With
// dryRun nothing is written.
function writeVersionsFile(id, versions, { dryRun = false } = {}) {
  const filePath = versionsFilePath(id);
  const text = serializeVersionsFile(id, versions);
  const before = fs.existsSync(filePath) ? fs.readFileSync(filePath, "utf8") : null;
  if (before === text) return false;
  if (!dryRun) {
    fs.mkdirSync(VERSIONS_DIR, { recursive: true });
    fs.writeFileSync(filePath, text);
  }
  return true;
}

// ---------------------------------------------------------------- changelog

// The local changelog for a catalogue entry: { file, versions: [...newest
// first], dates: Map(version -> date) }, or null when there is none.
function readChangelog(entry) {
  const candidates = [];
  const fromUrl = String(entry.changelogUrl || "").match(/\/changelogs\/([^?#]+)$/);
  if (fromUrl) {
    let rel;
    try { rel = decodeURIComponent(fromUrl[1]); } catch { rel = fromUrl[1]; }
    if (!rel.split("/").includes("..")) candidates.push(rel.endsWith(".json") ? rel : `${rel}.json`);
  }
  if (isSafeId(entry.id)) candidates.push(`${entry.id}.json`, `apps/${entry.id}.json`);
  for (const rel of candidates) {
    const filePath = path.join(ROOT, "changelogs", rel);
    if (!fs.existsSync(filePath)) continue;
    const data = JSON.parse(fs.readFileSync(filePath, "utf8"));
    const entries = Array.isArray(data && data.entries) ? data.entries : [];
    const versions = [];
    const dates = new Map();
    for (const item of entries) {
      const version = String((item && item.version) || "").trim();
      if (!version || dates.has(version)) continue;
      versions.push(version);
      const date = String(item.date || "").slice(0, 10);
      dates.set(version, isDate(date) ? date : "");
    }
    return { file: `changelogs/${rel}`, versions, dates };
  }
  return null;
}

// ---------------------------------------------------------------- ordering

// Compares dotted version numbers of any length: negative when a is older.
function compareVersionNumbers(a, b) {
  const pa = String(a).split(".");
  const pb = String(b).split(".");
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const na = parseInt(pa[i] || "0", 10) || 0;
    const nb = parseInt(pb[i] || "0", 10) || 0;
    if (na !== nb) return na - nb;
  }
  return 0;
}

// Orders version records newest first by where their version sits in the
// changelog. A version the changelog doesn't mention is slotted in by number
// and returned in `unplaced`, so a person can review where it landed.
function orderVersions(records, changelogVersions) {
  const rank = new Map();
  changelogVersions.forEach((version, i) => { if (!rank.has(version)) rank.set(version, i); });
  const ordered = records.filter((r) => rank.has(r.version)).sort((a, b) => rank.get(a.version) - rank.get(b.version));
  const unplaced = records.filter((r) => !rank.has(r.version)).sort((a, b) => compareVersionNumbers(b.version, a.version));
  for (const record of unplaced) {
    const at = ordered.findIndex((r) => compareVersionNumbers(r.version, record.version) < 0);
    if (at < 0) ordered.push(record);
    else ordered.splice(at, 0, record);
  }
  return { ordered, unplaced: unplaced.map((r) => r.version) };
}

// Two versions of one item must never share a zip: returns one message per
// clash of version string, zipUrl or sha256.
function findDuplicateVersions(records) {
  const problems = [];
  for (const field of ["version", "zipUrl", "sha256"]) {
    const seen = new Map();
    for (const record of records) {
      const value = record[field];
      if (!value) continue;
      if (seen.has(value)) problems.push(`v${seen.get(value)} and v${record.version} share the same ${field} (${value})`);
      else seen.set(value, record.version);
    }
  }
  return problems;
}

// ---------------------------------------------------------------- check

// Every problem with one versions file, given the catalogue entry it belongs to.
function validateVersionsFile(entry, data) {
  const problems = [];
  if (data.schema !== SCHEMA) problems.push(`"schema" is ${JSON.stringify(data.schema)}, expected ${SCHEMA}`);
  if (data.id !== entry.id) problems.push(`"id" is ${JSON.stringify(data.id)}, expected "${entry.id}"`);
  const versions = Array.isArray(data.versions) ? data.versions : [];
  if (!versions.length) return [...problems, `has no versions`];
  for (const record of versions) {
    const label = `v${record && record.version}`;
    if (!record || typeof record.version !== "string" || !record.version) { problems.push(`an entry has no "version"`); continue; }
    if (record.date !== "" && !isDate(record.date)) problems.push(`${label}: "date" is not YYYY-MM-DD`);
    if (!isHttps(record.zipUrl)) problems.push(`${label}: "zipUrl" is missing or not https`);
    if (!isSha256(record.sha256)) problems.push(`${label}: "sha256" is not 64 lowercase hex characters`);
    if (!isSize(record.sizeBytes)) problems.push(`${label}: "sizeBytes" is not a positive whole number`);
    if (typeof record.launchExe !== "string" || !record.launchExe) problems.push(`${label}: "launchExe" is missing`);
    if (record.exeSha256 !== undefined && !isSha256(record.exeSha256)) problems.push(`${label}: "exeSha256" is not 64 lowercase hex characters`);
    if (!STATUSES.includes(record.status)) problems.push(`${label}: "status" must be one of ${STATUSES.join(", ")}`);
    if (typeof record.statusReason !== "string") problems.push(`${label}: "statusReason" must be a string`);
  }
  problems.push(...findDuplicateVersions(versions.filter((r) => r && r.version)));
  const first = versions[0] || {};
  if (first.version !== String(entry.version)) {
    problems.push(`the catalogue's version ${entry.version} is not the first entry (the file starts with ${first.version})`);
  } else {
    if (first.zipUrl !== entry.zipUrl) problems.push(`v${first.version}: "zipUrl" differs from the catalogue entry`);
    for (const field of ["sha256", "sizeBytes"]) {
      if (entry[field] !== undefined && first[field] !== entry[field]) problems.push(`v${first.version}: "${field}" differs from the catalogue entry`);
    }
  }
  return problems;
}

// Checks every versions file against the catalogue without downloading
// anything. Returns a list of problems; empty means all is well.
function checkVersionIndex(entries) {
  const problems = [];
  const ids = new Set();
  for (const entry of entries) {
    ids.add(entry.id);
    if (!isSafeId(entry.id)) {
      if (entry.versionsUrl) problems.push(`${entry.id}: has "versionsUrl" but its id cannot be a file name`);
      continue;
    }
    let data = null;
    try {
      data = readVersionsFile(entry.id);
    } catch (err) {
      problems.push(`versions/${entry.id}.json: ${err.message}`);
      continue;
    }
    if (!data) {
      if (entry.versionsUrl) problems.push(`${entry.id}: has "versionsUrl" but versions/${entry.id}.json doesn't exist`);
      continue;
    }
    if (!entry.versionsUrl) problems.push(`${entry.id}: versions/${entry.id}.json exists but the catalogue entry has no "versionsUrl"`);
    else if (entry.versionsUrl !== versionsUrlFor(entry.id)) problems.push(`${entry.id}: "versionsUrl" should be ${versionsUrlFor(entry.id)}`);
    for (const problem of validateVersionsFile(entry, data)) problems.push(`versions/${entry.id}.json: ${problem}`);
  }
  if (fs.existsSync(VERSIONS_DIR)) {
    for (const name of fs.readdirSync(VERSIONS_DIR)) {
      if (!name.endsWith(".json")) continue;
      if (!ids.has(name.slice(0, -5))) problems.push(`versions/${name}: no catalogue entry has that id`);
    }
  }
  return problems;
}

// ---------------------------------------------------------------- history

// Every committed revision of one catalogue file, newest first, as
// [{ commit, entries: Map(id -> entry) }]. Read from git (two processes,
// whatever the number of commits); empty when git or the history isn't
// available. Revisions that aren't valid JSON are skipped.
function readCatalogueHistory({ file, key }) {
  const git = (args, input) => execFileSync("git", args, {
    cwd: ROOT,
    input,
    stdio: ["pipe", "pipe", "ignore"],
    maxBuffer: 1024 * 1024 * 1024,
  });
  try {
    const commits = git(["log", "--format=%H", "--", file]).toString("utf8").split("\n").filter(Boolean);
    if (!commits.length) return [];
    // cat-file --batch answers each "<commit>:<file>" line with
    // "<oid> <type> <size>\n<content>\n", or one line ending in " missing".
    const out = git(["cat-file", "--batch"], commits.map((commit) => `${commit}:${file}\n`).join(""));
    const history = [];
    let at = 0;
    for (const commit of commits) {
      const lineEnd = out.indexOf(0x0a, at);
      if (lineEnd < 0) break;
      const header = out.toString("utf8", at, lineEnd).split(" ");
      at = lineEnd + 1;
      if (header[header.length - 1] === "missing") continue;
      const size = Number(header[2]);
      if (header.length !== 3 || !Number.isInteger(size)) break;
      const text = out.toString("utf8", at, at + size);
      at += size + 1;
      try {
        const list = JSON.parse(text)[key];
        if (!Array.isArray(list)) continue;
        history.push({ commit, entries: new Map(list.filter((item) => item && item.id).map((item) => [item.id, item])) });
      } catch {
        // not valid JSON in that commit
      }
    }
    return history;
  } catch {
    return [];
  }
}

// The newest committed build of an item that is a different build from
// `entry` (its version and its zipUrl both differ), or null. An entry with
// such a build and no versions file has an older release that isn't indexed.
// A version or a zipUrl corrected on its own is not a second build.
function findEarlierBuild(entry, history) {
  for (const { commit, entries } of history || []) {
    const old = entries.get(entry.id);
    if (!old || old.version === undefined || !old.zipUrl) continue;
    if (String(old.version) === String(entry.version) || old.zipUrl === entry.zipUrl) continue;
    return { version: String(old.version), zipUrl: old.zipUrl, commit };
  }
  return null;
}

function unindexedBuildWarning(id, earlier) {
  return `v${earlier.version} was this entry's build in commit ${earlier.commit.slice(0, 7)}, but there is no versions/${id}.json, so players can't install it. Run: node scripts/backfill-version-index.js --only ${id}`;
}

// --check's second half: one warning per entry that has no versions file
// although git history shows an earlier build of it (for example a release
// whose catalogue change was committed before the fill script ran). Downloads
// nothing. `catalogues` is [{ list, history }].
function findUnindexedBuilds(catalogues) {
  const warnings = [];
  for (const { list, history } of catalogues) {
    for (const entry of list) {
      if (!isSafeId(entry.id) || fs.existsSync(versionsFilePath(entry.id))) continue;
      const earlier = findEarlierBuild(entry, history);
      if (earlier) warnings.push(`${entry.id}: ${unindexedBuildWarning(entry.id, earlier)}`);
    }
  }
  return warnings;
}

// ---------------------------------------------------------------- upsert

// Records a catalogue entry (the latest build) in its versions file.
//
//   entry     the catalogue entry with its metadata filled in
//   previous  the same entry as last committed, or null. When the item has no
//             versions file yet and this differs from `entry`, the item just
//             got its second release: the file is created with both builds.
//   history   readCatalogueHistory() of the entry's catalogue. When the item
//             has no versions file and `previous` shows no new release, an
//             earlier build found here is reported with the backfill command.
//
// Returns { action, count, wantsVersionsUrl, notes, warnings }, where action
// is "none" (single-version item), "created", "updated" or "unchanged".
function upsertLatestVersion({ entry, previous = null, history = [], dryRun = false, today = new Date().toISOString().slice(0, 10) }) {
  const out = { action: "none", count: 0, wantsVersionsUrl: false, notes: [], warnings: [] };
  if (!isSafeId(entry.id)) return out;
  const version = String(entry.version);
  const changelog = readChangelog(entry);
  const dateOf = (v) => (changelog && changelog.dates.get(v)) || "";
  const backfill = `node scripts/backfill-version-index.js --only ${entry.id}`;

  const data = readVersionsFile(entry.id);
  let versions;
  if (data) {
    versions = data.versions.map(normalizeVersion);
  } else {
    if (!previous || String(previous.version) === version) {
      // Nothing changed since the last commit, so this run can't see a new
      // release. One committed before the script ran shows in the history.
      const earlier = findEarlierBuild(entry, history);
      if (earlier) out.warnings.push(unindexedBuildWarning(entry.id, earlier));
      return out;
    }
    if (previous.zipUrl === entry.zipUrl) {
      out.warnings.push(`version changed from ${previous.version} to ${version} but zipUrl didn't. If this is a new build, never replace a published zip: upload it to its own <id>-v<version> release`);
      return out;
    }
    if (!isHttps(previous.zipUrl) || !isSha256(previous.sha256) || !isSize(previous.sizeBytes)) {
      out.warnings.push(`v${previous.version} has no sha256/sizeBytes in the committed catalogue, so versions/${entry.id}.json was not created. Run: ${backfill}`);
      return out;
    }
    versions = [normalizeVersion({ ...previous, date: dateOf(String(previous.version)), status: "active", statusReason: "" })];
    if (!versions[0].date) out.warnings.push(`v${previous.version} has no changelog entry, so its date is empty in versions/${entry.id}.json. Add one, or run: ${backfill}`);
  }

  if (!isHttps(entry.zipUrl) || !isSha256(entry.sha256) || !isSize(entry.sizeBytes)) {
    out.warnings.push(`versions/${entry.id}.json not updated: v${version} has no https zipUrl, sha256 or sizeBytes yet`);
    return out;
  }
  const existing = versions.find((r) => r.version === version);
  const clash = versions.find((r) => r.version !== version && (r.zipUrl === entry.zipUrl || r.sha256 === entry.sha256));
  if (clash) {
    out.warnings.push(`versions/${entry.id}.json not updated: v${version} has the same zip (URL or hash) as v${clash.version}. Never replace a published zip: upload the new build to its own <id>-v<version> release`);
    return out;
  }
  if (existing && existing.sha256 !== entry.sha256) {
    out.warnings.push(`the zip of published v${version} changed (sha256 ${existing.sha256} -> ${entry.sha256}). Never replace a published zip; bump the version instead`);
  }
  if (!entry.launchExe) out.warnings.push(`v${version} has no launchExe; set it in the catalogue and run this again`);
  if (!dateOf(version) && !(existing && existing.date)) {
    out.warnings.push(`no changelog entry for v${version}; today's date (${today}) was used in versions/${entry.id}.json`);
  }

  const latest = normalizeVersion({
    version,
    date: dateOf(version) || (existing && existing.date) || today,
    zipUrl: entry.zipUrl,
    sha256: entry.sha256,
    sizeBytes: entry.sizeBytes,
    launchExe: entry.launchExe,
    exeSha256: entry.exeSha256,
    status: existing ? existing.status : "active",
    statusReason: existing ? existing.statusReason : "",
  });
  // The catalogue's version always leads; the others keep the order they had.
  const next = [latest, ...versions.filter((r) => r !== existing)];
  if (existing && versions[0] !== existing) out.warnings.push(`v${version} was not the first entry of versions/${entry.id}.json; it was moved to the top. Check the order`);

  const changed = writeVersionsFile(entry.id, next, { dryRun });
  out.action = !data ? "created" : changed ? "updated" : "unchanged";
  out.count = next.length;
  out.wantsVersionsUrl = true;
  if (out.action !== "unchanged") {
    out.notes.push(`versions/${entry.id}.json ${dryRun ? "would be " : ""}${out.action} (${next.length} versions, v${version} first)`);
  }
  return out;
}

module.exports = {
  SCHEMA,
  VERSIONS_DIR,
  STATUSES,
  isHttps,
  isSha256,
  isSize,
  isSafeId,
  versionsFilePath,
  versionsUrlFor,
  normalizeVersion,
  readVersionsFile,
  writeVersionsFile,
  readChangelog,
  compareVersionNumbers,
  orderVersions,
  findDuplicateVersions,
  validateVersionsFile,
  checkVersionIndex,
  readCatalogueHistory,
  findEarlierBuild,
  findUnindexedBuilds,
  upsertLatestVersion,
};
