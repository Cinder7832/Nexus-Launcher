#!/usr/bin/env node
"use strict";

// Builds versions/<id>.json from the GitHub releases that already exist, for
// every game or app with at least one build older than the catalogue's, and
// adds "versionsUrl" to those catalogue entries.
//
// New releases are indexed by fill-catalogue-metadata.js; this script is for
// the builds published before the index existed, and for repairing one item
// (--only <id>). It is safe to run again: versions already in a file are not
// downloaded a second time, and a second run changes nothing.
//
// What it does:
//   - lists every release (GitHub API, no sign-in; one request per 100);
//   - finds each entry's latest build by matching its zipUrl to a release
//     asset, never by tag;
//   - reads <id> and <version> from the other tags as <id>-v<version>, or from
//     scripts/version-tag-map.json for tags that don't follow that;
//   - skips launcher releases (v*), releases without exactly one .zip asset
//     and tags it can't place, printing each one;
//   - downloads only the older zips, one at a time, to read launchExe and
//     exeSha256, and checks each zip's hash and size against the API;
//   - dates each version from its changelog entry (else its release date) and
//     orders the file as the changelog does;
//   - fails when two versions of an item share a zipUrl or hash, or when the
//     hash of an indexed version has changed (see --accept-reupload).
//
// Usage:
//   node scripts/backfill-version-index.js [--dry-run] [--only <id>]...
//                                          [--accept-reupload <id>@<version>]...
//
// No dependencies: only Node's built-in modules.

const fs = require("fs");
const os = require("os");
const path = require("path");
const https = require("https");

const { CATALOGUES, readCatalogue, applyEntryEdits } = require("./catalogue-text");
const { inspectZip } = require("./catalogue-zip");
const {
  isHttps,
  isSha256,
  isSize,
  isSafeId,
  versionsUrlFor,
  normalizeVersion,
  readVersionsFile,
  writeVersionsFile,
  readChangelog,
  orderVersions,
  findDuplicateVersions,
  checkVersionIndex,
} = require("./version-index");

const RELEASES_URL = "https://api.github.com/repos/Cinder7832/Nexus-Launcher/releases?per_page=100";
const TAG_MAP_FILE = path.join(__dirname, "version-tag-map.json");
const USAGE = "Usage: node scripts/backfill-version-index.js [--dry-run] [--only <id>]... [--accept-reupload <id>@<version>]...";

// ---------------------------------------------------------------- arguments

function parseArgs(argv) {
  const opts = { dryRun: false, only: new Set(), acceptReupload: new Set() };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const value = (name) => {
      const next = arg.includes("=") ? arg.slice(arg.indexOf("=") + 1) : argv[++i];
      if (!next) throw new Error(`${name} needs a value`);
      return next;
    };
    if (arg === "--dry-run") opts.dryRun = true;
    else if (arg === "--only" || arg.startsWith("--only=")) opts.only.add(value("--only"));
    else if (arg === "--accept-reupload" || arg.startsWith("--accept-reupload=")) {
      const target = value("--accept-reupload");
      if (!/^[^@]+@[^@]+$/.test(target)) throw new Error(`--accept-reupload needs <id>@<version>, got "${target}"`);
      opts.acceptReupload.add(target);
    } else if (arg === "--help" || arg === "-h") {
      console.log(USAGE);
      process.exit(0);
    } else throw new Error(`Unknown argument: ${arg}`);
  }
  return opts;
}

// ---------------------------------------------------------------- releases

function getJson(url) {
  return new Promise((resolve, reject) => {
    const headers = { "User-Agent": "catalogue-version-index", Accept: "application/vnd.github+json" };
    const req = https.get(url, { headers }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("error", reject);
      res.on("end", () => {
        const body = Buffer.concat(chunks).toString("utf8");
        if (res.statusCode !== 200) {
          const limited = res.headers["x-ratelimit-remaining"] === "0";
          const reset = Number(res.headers["x-ratelimit-reset"]);
          const when = limited && reset ? ` GitHub allows 60 requests an hour without sign-in; try again after ${new Date(reset * 1000).toLocaleTimeString()}.` : "";
          return reject(new Error(`GitHub API answered HTTP ${res.statusCode} for ${url}.${when}`));
        }
        try {
          resolve({ data: JSON.parse(body), link: String(res.headers.link || "") });
        } catch (err) {
          reject(new Error(`GitHub API sent invalid JSON: ${err.message}`));
        }
      });
    });
    req.on("error", reject);
    req.setTimeout(60000, () => req.destroy(new Error("GitHub API request timed out")));
  });
}

// Every release of the repo, following the Link header from page to page.
async function listReleases() {
  const releases = [];
  let url = RELEASES_URL;
  for (let page = 1; url; page++) {
    if (page > 50) throw new Error("Release list has more than 50 pages; stopping");
    const { data, link } = await getJson(url);
    if (!Array.isArray(data)) throw new Error("GitHub API did not return a list of releases");
    releases.push(...data);
    const next = link.match(/<([^>]+)>\s*;\s*rel="next"/);
    url = next ? next[1] : null;
    if (url && !url.startsWith("https://api.github.com/")) throw new Error(`Unexpected next page: ${url}`);
  }
  return releases;
}

const sameUrl = (value) => {
  try { return new URL(String(value)).href; } catch { return String(value); }
};

// Sorts every release into "a build of a catalogue entry" or "skipped".
// Returns { builds: Map(id -> [{ version, tag, asset, publishedDate, isLatest }]), skipped: [{ tag, reason }], notes }.
function sortReleases(releases, entries, tagMap) {
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const byZipUrl = new Map(entries.filter((entry) => entry.zipUrl).map((entry) => [sameUrl(entry.zipUrl), entry]));
  const builds = new Map();
  const skipped = [];
  const notes = [];

  for (const release of releases) {
    const tag = String(release.tag_name || "");
    const skip = (reason) => skipped.push({ tag, reason });
    if (release.draft) { skip("draft release"); continue; }
    if (/^v\d/.test(tag)) { skip("launcher release"); continue; }
    const assets = Array.isArray(release.assets) ? release.assets : [];
    const zips = assets.filter((asset) => /\.zip$/i.test(String(asset.name || "")));
    if (zips.length !== 1) {
      skip(`${zips.length} .zip assets, needs exactly one (assets: ${assets.map((a) => a.name).join(", ") || "none"})`);
      continue;
    }
    const asset = zips[0];
    const latestOf = byZipUrl.get(sameUrl(asset.browser_download_url));
    const mapped = Object.prototype.hasOwnProperty.call(tagMap, tag) ? tagMap[tag] : null;
    const parsed = tag.match(/^(.+)-v(\d[^/]*)$/);

    let id;
    let version;
    if (latestOf) {
      // The catalogue points at this zip, so the catalogue says what it is.
      id = latestOf.id;
      version = String(latestOf.version);
      const claimed = mapped ? `${mapped.id} ${mapped.version}` : parsed ? `${parsed[1]} ${parsed[2]}` : "";
      if (claimed !== `${id} ${version}` && !mapped) notes.push(`${tag}: is ${id} ${version} (the catalogue's zipUrl), though the tag reads as "${claimed}". Add it to scripts/version-tag-map.json`);
      else if (claimed !== `${id} ${version}`) notes.push(`${tag}: scripts/version-tag-map.json says ${claimed}, but the catalogue's zipUrl makes it ${id} ${version}; the catalogue wins`);
    } else if (mapped) {
      id = String(mapped.id);
      version = String(mapped.version);
    } else if (parsed && byId.has(parsed[1])) {
      id = parsed[1];
      version = parsed[2];
    } else {
      skip(`unmapped tag: not <id>-v<version> for a catalogue id (add it to scripts/version-tag-map.json to index it)`);
      continue;
    }
    if (!byId.has(id)) { skip(`maps to "${id}", which is not in the catalogue`); continue; }
    if (!builds.has(id)) builds.set(id, []);
    builds.get(id).push({
      version,
      tag,
      asset,
      publishedDate: String(release.published_at || release.created_at || "").slice(0, 10),
      isLatest: Boolean(latestOf),
    });
  }
  return { builds, skipped, notes };
}

const apiSha256 = (asset) => {
  const m = String(asset.digest || "").match(/^sha256:([0-9a-f]{64})$/i);
  return m ? m[1].toLowerCase() : "";
};

// ---------------------------------------------------------------- one item

// Indexes one catalogue entry. Returns { count, downloaded, pending, unplaced }
// and reports problems through `fail`.
async function indexEntry({ entry, builds, changelog, opts, tmpDir, fail, log }) {
  const id = entry.id;
  const latestVersion = String(entry.version);
  const result = { count: 0, downloaded: 0, pending: 0, unplaced: [], complete: false };
  const dateOf = (version, fallback) => (changelog && changelog.dates.get(version)) || fallback || "";

  // What must be true before anything is downloaded.
  const seenVersions = new Map();
  for (const build of builds) {
    if (seenVersions.has(build.version)) {
      fail(`releases ${seenVersions.get(build.version)} and ${build.tag} are both version ${build.version}; fix scripts/version-tag-map.json`);
      return result;
    }
    seenVersions.set(build.version, build.tag);
  }
  const latestBuild = builds.find((build) => build.isLatest) || null;
  const stray = builds.find((build) => !build.isLatest && build.version === latestVersion);
  if (stray) {
    fail(`release ${stray.tag} reads as version ${latestVersion}, the catalogue's version, but is not the catalogue's zip. Map it to its real version in scripts/version-tag-map.json`);
    return result;
  }
  if (!isHttps(entry.zipUrl) || !isSha256(entry.sha256) || !isSize(entry.sizeBytes) || !entry.launchExe) {
    fail(`the catalogue entry has no https zipUrl, sha256, sizeBytes or launchExe. Run: node scripts/fill-catalogue-metadata.js --only ${id}`);
    return result;
  }
  if (latestBuild) {
    const digest = apiSha256(latestBuild.asset);
    if (digest && digest !== entry.sha256) { fail(`v${latestVersion}: sha256 in the catalogue (${entry.sha256}) is not the release's (${digest}). Run: node scripts/fill-catalogue-metadata.js --only ${id}`); return result; }
    if (latestBuild.asset.size !== entry.sizeBytes) { fail(`v${latestVersion}: sizeBytes in the catalogue (${entry.sizeBytes}) is not the release's (${latestBuild.asset.size}). Run: node scripts/fill-catalogue-metadata.js --only ${id}`); return result; }
  }
  const planned = [
    { version: latestVersion, zipUrl: entry.zipUrl, sha256: entry.sha256 },
    ...builds.filter((build) => !build.isLatest).map((build) => ({ version: build.version, zipUrl: build.asset.browser_download_url, sha256: apiSha256(build.asset) })),
  ];
  const clashes = findDuplicateVersions(planned);
  if (clashes.length) {
    for (const clash of clashes) fail(`${clash}. Two versions must never share a zip`);
    return result;
  }

  // Start from what the file already has, so an interrupted run resumes.
  const existing = readVersionsFile(id);
  const records = new Map();
  for (const record of existing ? existing.versions : []) records.set(String(record.version), normalizeVersion(record));
  for (const version of records.keys()) {
    if (version !== latestVersion && !seenVersions.has(version)) log(`  note: v${version} is in versions/${id}.json but has no release; kept as it is`);
  }

  let wrote = false;
  const save = () => {
    const { ordered, unplaced } = orderVersions([...records.values()], changelog ? changelog.versions : []);
    result.unplaced = unplaced;
    result.count = ordered.length;
    const problems = findDuplicateVersions(ordered);
    if (problems.length) throw new Error(problems.join("; "));
    if (writeVersionsFile(id, ordered, { dryRun: opts.dryRun })) wrote = true;
  };

  const before = records.get(latestVersion);
  records.set(latestVersion, normalizeVersion({
    version: latestVersion,
    date: dateOf(latestVersion, (latestBuild && latestBuild.publishedDate) || (before && before.date)),
    zipUrl: entry.zipUrl,
    sha256: entry.sha256,
    sizeBytes: entry.sizeBytes,
    launchExe: entry.launchExe,
    exeSha256: entry.exeSha256,
    status: before ? before.status : "active",
    statusReason: before ? before.statusReason : "",
  }));

  let failed = 0;
  for (const build of builds.filter((b) => !b.isLatest)) {
    const { version, asset, tag } = build;
    const label = `v${version}`;
    const url = asset.browser_download_url;
    const digest = apiSha256(asset);
    const have = records.get(version);
    const date = dateOf(version, build.publishedDate);

    if (!isHttps(url)) { fail(`${label}: release ${tag} has no https download URL`); failed++; continue; }
    if (have && isSha256(have.sha256) && isSize(have.sizeBytes) && have.launchExe) {
      const moved = have.zipUrl !== url;
      const changed = (digest && digest !== have.sha256) || asset.size !== have.sizeBytes;
      if (!moved && !changed) {
        records.set(version, normalizeVersion({ ...have, date: date || have.date }));
        continue;
      }
      if (!opts.acceptReupload.has(`${id}@${version}`)) {
        const what = changed ? `its zip changed (indexed sha256 ${have.sha256}, ${have.sizeBytes} bytes; release now ${digest || "no digest"}, ${asset.size} bytes)` : `its zipUrl changed (${have.zipUrl} -> ${url})`;
        fail(`${label}: already indexed, but ${what}. A published zip must never be replaced. If this was meant, run again with --accept-reupload ${id}@${version}`);
        failed++;
        continue;
      }
      log(`  ${label}: re-indexing (--accept-reupload)`);
    }

    if (opts.dryRun) {
      log(`  ${label}: would download ${asset.name} (${asset.size} bytes) from ${tag}`);
      result.pending++;
      continue;
    }

    let info = null;
    let lastError = null;
    for (let attempt = 1; attempt <= 2 && !info; attempt++) {
      try {
        log(`  ${label}: downloading ${asset.name} from ${tag} (${(asset.size / 1048576).toFixed(1)} MB)${attempt > 1 ? ", second try" : ""}`);
        info = await inspectZip({ url, zipPath: path.join(tmpDir, `${id}-${records.size}-${attempt}.zip`), fallbackExe: entry.launchExe });
      } catch (err) {
        lastError = err;
        log(`  ${label}: download failed: ${err.message}`);
      }
    }
    if (!info) { fail(`${label}: could not download ${url}: ${lastError.message}`); failed++; continue; }
    result.downloaded++;

    if (digest && digest !== info.sha256) { fail(`${label}: downloaded zip's sha256 (${info.sha256}) is not the one GitHub reports (${digest}); not indexed`); failed++; continue; }
    if (asset.size !== info.sizeBytes) { fail(`${label}: downloaded ${info.sizeBytes} bytes, GitHub reports ${asset.size}; not indexed`); failed++; continue; }
    if (!digest) log(`  ${label}: note: GitHub reports no digest for this asset; only its size was checked`);
    if (!info.launchExe) { fail(`${label}: ${info.warnings.join("; ") || "no launchExe found"}; not indexed`); failed++; continue; }
    for (const warning of info.warnings) log(`  ${label}: ! ${warning}`);
    const twin = [...records.values()].find((r) => r.version !== version && r.sha256 === info.sha256);
    if (twin) { fail(`${label}: its zip is identical to v${twin.version}'s (sha256 ${info.sha256}); not indexed`); failed++; continue; }

    records.set(version, normalizeVersion({
      version,
      date,
      zipUrl: url,
      sha256: info.sha256,
      sizeBytes: info.sizeBytes,
      launchExe: info.launchExe,
      exeSha256: info.exeSha256,
      status: have ? have.status : "active",
      statusReason: have ? have.statusReason : "",
    }));
    log(`  ${label}: ${info.launchExe}, sha256 ${info.sha256.slice(0, 12)}…, matches the release`);
    save(); // after every zip, so a stopped run loses nothing
  }

  if (opts.dryRun && result.pending) {
    result.count = records.size + result.pending;
    return result;
  }
  save();
  result.complete = failed === 0;
  log(`  versions/${id}.json: ${result.count} versions${wrote ? (opts.dryRun ? " (would be written)" : " (written)") : " (unchanged)"}`);
  return result;
}

// ---------------------------------------------------------------- main

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const log = (line) => console.log(line);
  const tagMap = JSON.parse(fs.readFileSync(TAG_MAP_FILE, "utf8"));
  const catalogues = CATALOGUES.map(readCatalogue);
  const entries = catalogues.flatMap((catalogue) => catalogue.list);
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  for (const id of opts.only) if (!byId.has(id)) throw new Error(`--only ${id}: no entry with that id`);
  for (const target of opts.acceptReupload) if (!byId.has(target.split("@")[0])) throw new Error(`--accept-reupload ${target}: no entry with that id`);

  const releases = await listReleases();
  log(`${releases.length} releases found.`);
  const { builds, skipped, notes } = sortReleases(releases, entries, tagMap);

  log(`\nSkipped releases (${skipped.length}):`);
  for (const { tag, reason } of skipped) log(`- ${tag}: ${reason}`);
  if (notes.length) {
    log(`\nNotes (${notes.length}):`);
    for (const note of notes) log(`- ${note}`);
  }

  const notOnGithub = entries.filter((entry) => !(builds.get(entry.id) || []).some((build) => build.isLatest));
  if (notOnGithub.length) {
    log(`\nEntries whose zipUrl is not a release asset of this repo (${notOnGithub.length}); their latest build comes from the catalogue alone:`);
    for (const entry of notOnGithub) log(`- ${entry.id} ${entry.version}: ${entry.zipUrl}`);
  }

  // Both mismatch lists, over every entry, before any download.
  const changelogs = new Map(entries.map((entry) => [entry.id, readChangelog(entry)]));
  const noChangelogEntry = [];
  const noRelease = [];
  for (const entry of entries) {
    const changelog = changelogs.get(entry.id);
    const released = new Map((builds.get(entry.id) || []).map((build) => [build.version, build.tag]));
    for (const [version, tag] of released) {
      if (!changelog) noChangelogEntry.push(`${entry.id} ${version} (${tag}): no changelog file`);
      else if (!changelog.dates.has(version)) noChangelogEntry.push(`${entry.id} ${version} (${tag}): not in ${changelog.file}`);
    }
    for (const version of changelog ? changelog.versions : []) {
      if (!released.has(version) && version !== String(entry.version)) noRelease.push(`${entry.id} ${version}: in ${changelog.file}, no release found`);
    }
  }

  const errors = [];
  const tmpDir = opts.dryRun ? null : fs.mkdtempSync(path.join(os.tmpdir(), "nexus-version-index-"));
  const summary = [];
  const wantsUrl = new Set();
  try {
    for (const entry of entries) {
      if (opts.only.size && !opts.only.has(entry.id)) continue;
      const entryBuilds = builds.get(entry.id) || [];
      if (!entryBuilds.some((build) => !build.isLatest)) continue; // one build only: no versions file
      log(`\n${entry.id} (${entryBuilds.filter((build) => !build.isLatest).length} older builds)`);
      const fail = (message) => { errors.push(`${entry.id}: ${message}`); log(`  ERROR: ${message}`); };
      if (!isSafeId(entry.id)) { fail("its id cannot be used as a file name"); continue; }
      try {
        const result = await indexEntry({ entry, builds: entryBuilds, changelog: changelogs.get(entry.id), opts, tmpDir, fail, log });
        summary.push({ id: entry.id, ...result });
        if (result.count >= 2 && (opts.dryRun || readVersionsFile(entry.id))) wantsUrl.add(entry.id);
      } catch (err) {
        fail(err.message);
      }
    }
  } finally {
    if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // versionsUrl on exactly the entries that now have a versions file.
  for (const catalogue of catalogues) {
    const edits = [];
    catalogue.list.forEach((entry, index) => {
      const versionsUrl = versionsUrlFor(entry.id);
      if (wantsUrl.has(entry.id) && entry.versionsUrl !== versionsUrl) edits.push({ index, changes: [["versionsUrl", versionsUrl]] });
    });
    if (!edits.length) continue;
    const text = applyEntryEdits(catalogue, edits);
    if (opts.dryRun) log(`\n[dry run] ${catalogue.file}: versionsUrl would be set on ${edits.length} entr${edits.length === 1 ? "y" : "ies"}`);
    else {
      fs.writeFileSync(catalogue.filePath, text);
      log(`\nWrote ${catalogue.file} (versionsUrl set on ${edits.length} entr${edits.length === 1 ? "y" : "ies"})`);
    }
  }

  log(`\nVersions files (${summary.length}):`);
  for (const item of summary) {
    const pending = item.pending ? `, ${item.pending} to download` : "";
    log(`- ${item.id}: ${item.count} versions, ${item.downloaded} downloaded this run${pending}${item.complete || opts.dryRun ? "" : " (INCOMPLETE)"}`);
  }
  const unplaced = summary.flatMap((item) => item.unplaced.map((version) => `${item.id} ${version}`));
  log(`\nPlaced by version number because the changelog doesn't list them; review their order (${unplaced.length}):`);
  for (const line of unplaced) log(`- ${line}`);
  log(`\nReleases without a changelog entry (${noChangelogEntry.length}):`);
  for (const line of noChangelogEntry) log(`- ${line}`);
  log(`\nChangelog entries without a release (${noRelease.length}):`);
  for (const line of noRelease) log(`- ${line}`);

  if (!opts.dryRun) {
    const fresh = CATALOGUES.flatMap((catalogue) => readCatalogue(catalogue).list);
    for (const problem of checkVersionIndex(fresh)) errors.push(`check: ${problem}`);
  }
  if (errors.length) {
    log(`\nErrors (${errors.length}):`);
    for (const error of errors) log(`- ${error}`);
    process.exitCode = 1;
  } else log(`\nDone${opts.dryRun ? " (dry run, nothing written)" : ""}. No errors.`);
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err.stack || err.message);
    process.exit(1);
  });
}

module.exports = { sortReleases };
