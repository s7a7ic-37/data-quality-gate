import { readFile, stat } from "node:fs/promises";
import { asJson, maxFileBytes, readRows, summarizeBatch, validateBatch } from "../web/gate.js";

async function load(path, name) {
  const file = await stat(path);
  if (!file.isFile()) throw new Error(`${name} must be a file.`);
  if (file.size > maxFileBytes) throw new Error(`${name} exceeds 500 KB.`);
  const bytes = await readFile(path);
  return { bytes, rows: readRows(bytes, name) };
}

const args = process.argv.slice(2);
const summary = args[0] === "--summary";
const paths = summary ? args.slice(1) : args;
if (paths.length !== 2) {
  console.error("Usage: node scripts/check.js [--summary] customers.json orders.json");
  process.exitCode = 2;
} else {
  try {
    const customers = await load(paths[0], "Customers JSON");
    const orders = await load(paths[1], "Orders JSON");
    const result = validateBatch(customers.rows, orders.rows);
    const output = summary ? await summarizeBatch(result, { customers: customers.bytes, orders: orders.bytes }) : result;
    process.stdout.write(asJson(output));
    process.exitCode = result.pass ? 0 : 1;
  } catch (error) {
    console.error(error.code ? "Could not read both input files." : error.message);
    process.exitCode = 2;
  }
}
