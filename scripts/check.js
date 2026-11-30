import { readFile, stat } from "node:fs/promises";
import { asJson, maxFileBytes, readRows, validateBatch } from "../web/gate.js";

async function load(path, name) {
  const file = await stat(path);
  if (!file.isFile()) throw new Error(`${name} must be a file.`);
  if (file.size > maxFileBytes) throw new Error(`${name} exceeds 500 KB.`);
  return readRows(await readFile(path), name);
}

const paths = process.argv.slice(2);
if (paths.length !== 2) {
  console.error("Usage: node scripts/check.js customers.json orders.json");
  process.exitCode = 2;
} else {
  try {
    const customers = await load(paths[0], "Customers JSON");
    const orders = await load(paths[1], "Orders JSON");
    const result = validateBatch(customers, orders);
    process.stdout.write(asJson(result));
    process.exitCode = result.pass ? 0 : 1;
  } catch (error) {
    console.error(error.code ? "Could not read both input files." : error.message);
    process.exitCode = 2;
  }
}
