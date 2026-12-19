"use strict";

// Reads games-catalogue.json and apps-catalogue.json and edits single fields
// in them as text, so their formatting and field order stay exactly as they
// were. Shared by fill-catalogue-metadata.js and backfill-version-index.js.

const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const CATALOGUES = [
  { file: "games-catalogue.json", key: "games" },
  { file: "apps-catalogue.json", key: "apps" },
];
// Where a new field goes: right after the nearest earlier field of its group
// that the entry already has.
const FIELD_GROUPS = [
  ["version", "changelogUrl", "versionsUrl"],
  ["zipUrl", "sha256", "sizeBytes", "launchExe", "exeSha256"],
];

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
// field exists, otherwise adds a line after the nearest earlier field of its
// group in FIELD_GROUPS, with the same indentation and line ending.
function setField(objText, field, value) {
  const json = JSON.stringify(value);
  const existing = findField(objText, field);
  if (existing) return objText.slice(0, existing.valueStart) + json + objText.slice(existing.valueEnd);
  const group = FIELD_GROUPS.find((g) => g.includes(field));
  if (!group) throw new Error(`Cannot place ${field}: not a field this script writes`);
  let anchor = null;
  for (let k = group.indexOf(field) - 1; k >= 0 && !anchor; k--) anchor = findField(objText, group[k]);
  if (!anchor) throw new Error(`Cannot place ${field}: no ${group[0]} in entry`);
  const indent = objText.slice(anchor.lineStart, anchor.keyStart).match(/^[ \t]*/)[0];
  const eol = objText.includes("\r\n") ? "\r\n" : "\n";
  const afterValue = objText.slice(anchor.valueEnd).match(/^\s*,/);
  if (afterValue) {
    const insertAt = anchor.valueEnd + afterValue[0].length;
    return objText.slice(0, insertAt) + `${eol}${indent}"${field}": ${json},` + objText.slice(insertAt);
  }
  // The anchor is the last field: give it a comma and add ours after it.
  return objText.slice(0, anchor.valueEnd) + `,${eol}${indent}"${field}": ${json}` + objText.slice(anchor.valueEnd);
}

// Reads one catalogue file: its text, its parsed entries, and where each
// entry's object sits in the text.
function readCatalogue({ file, key }) {
  const filePath = path.join(ROOT, file);
  const text = fs.readFileSync(filePath, "utf8");
  const list = JSON.parse(text)[key] || [];
  const spans = findEntrySpans(text, key);
  if (spans.length !== list.length) throw new Error(`${file}: found ${spans.length} objects, expected ${list.length}`);
  return { file, key, filePath, text, list, spans };
}

// Applies [{ index, changes: [[field, value], ...] }] to a catalogue's text
// and returns the new text. Edits run from the last entry back so earlier
// offsets stay valid. The result must still be valid JSON.
function applyEntryEdits(catalogue, edits) {
  let text = catalogue.text;
  for (const { index, changes } of [...edits].sort((a, b) => b.index - a.index)) {
    const [start, end] = catalogue.spans[index];
    let obj = text.slice(start, end);
    for (const [field, value] of changes) obj = setField(obj, field, value);
    text = text.slice(0, start) + obj + text.slice(end);
  }
  JSON.parse(text);
  return text;
}

module.exports = { ROOT, CATALOGUES, findEntrySpans, findField, setField, readCatalogue, applyEntryEdits };
