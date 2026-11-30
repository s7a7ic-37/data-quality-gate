import { readFile, stat } from "node:fs/promises";
import { asJson, compareSummaries, maxFileBytes, maxSummaryBytes, readRows, readSummary, summarizeBatch, validateBatch } from "../web/gate.js";

async function loadBytes(path, name, limit, limitLabel) {
  const file = await stat(path);
  if (!file.isFile()) throw new Error(`${name} must be a file.`);
  if (file.size > limit) throw new Error(`${name} exceeds ${limitLabel}.`);
  return readFile(path);
}

async function load(path, name) {
  const bytes = await loadBytes(path, name, maxFileBytes, "500 KB");
  return { bytes, rows: readRows(bytes, name) };
}

async function loadEarlier(path) {
  const bytes = await loadBytes(path, "Earlier summary", maxSummaryBytes, "4 KB").catch(error => {
    if (error.code) throw new Error("Could not read the earlier summary file.");
    throw error;
  });
  return readSummary(bytes);
}

const args = process.argv.slice(2);
const summary = args[0] === "--summary";
const compare = args[0] === "--compare";
let paths = args;
if (summary) paths = args.slice(1);
if (compare) paths = args.slice(2);
if (paths.length !== 2) {
  console.error("Usage: node scripts/check.js [--summary | --compare earlier-summary.json] customers.json orders.json");
  process.exitCode = 2;
} else {
  try {
    const earlier = compare ? await loadEarlier(args[1]) : undefined;
    const customers = await load(paths[0], "Customers JSON");
    const orders = await load(paths[1], "Orders JSON");
    const result = validateBatch(customers.rows, orders.rows);
    let output = result;
    if (summary || earlier) {
      const current = await summarizeBatch(result, { customers: customers.bytes, orders: orders.bytes });
      output = earlier ? {
        rulesVersion: current.rulesVersion,
        pass: current.pass,
        comparison: compareSummaries(earlier, current),
      } : current;
    }
    process.stdout.write(asJson(output));
    process.exitCode = result.pass ? 0 : 1;
  } catch (error) {
    console.error(error.code ? "Could not read both input files." : error.message);
    process.exitCode = 2;
  }
}
