import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { asJson, maxFileBytes, maxRows, readRows, summarizeBatch, validateBatch } from "../web/gate.js";

const encode = (value) => Buffer.from(JSON.stringify(value));
const rootUrl = new URL("../", import.meta.url);
const root = fileURLToPath(rootUrl);
const customersFile = "web/sample/customers.json";
const ordersFile = "web/sample/orders.json";
const sample = { customers: readFileSync(new URL(customersFile, rootUrl)), orders: readFileSync(new URL(ordersFile, rootUrl)) };
const customers = readRows(sample.customers, "Customers JSON");
const orders = readRows(sample.orders, "Orders JSON");
const customer = { id: "CUS-0001", name: "Orchard Wholesale", region: "East" };
const order = { id: "ORD-0001", customerId: customer.id, units: 1, shipDate: "2028-02-29", service: "standard" };

function runCli(...paths) {
  return spawnSync(process.execPath, ["scripts/check.js", ...paths], { cwd: root, encoding: "utf8" });
}

test("sample decisions and ordered exports are identical on repeat runs", () => {
  const first = validateBatch(customers, orders);
  const second = validateBatch(customers, orders);
  assert.equal(asJson(first), asJson(second));
  assert.equal(first.pass, false);
  assert.equal(first.accepted.customers.length, 9);
  assert.equal(first.accepted.orders.length, 12);
  assert.equal(first.rejected.customers.length, 5);
  assert.equal(first.rejected.orders.length, 8);
  const acceptedIds = new Set(first.accepted.customers.map(({ id }) => id));
  assert.ok(first.accepted.orders.every(({ customerId }) => acceptedIds.has(customerId)));
  assert.ok(first.rejected.orders.some(({ issues }) => issues.some(({ code }) => code === "customer-missing")));
  assert.ok(first.rejected.orders.some(({ issues }) => issues.some(({ code }) => code === "customer-rejected")));
});

test("keeps accepted records, input order and unknown columns", () => {
  const input = [{ ...order, note: { collector: "Route A" } }, { ...order, id: "ORD-0002", units: 10_000 }];
  const batch = validateBatch([customer], input);
  assert.deepEqual(batch, {
    pass: true,
    accepted: { customers: [customer], orders: input },
    rejected: { customers: [], orders: [] },
  });
});

test("reports row numbers and field errors without coercing values", () => {
  const invalidCustomer = { id: "CUS-0002", name: "  ", region: "N" };
  const invalidOrder = { ...order, customerId: "bad id", units: "3", shipDate: "2027-02-29", service: null };
  const result = validateBatch([customer, null, invalidCustomer], [invalidOrder]);
  assert.deepEqual(result.rejected.customers.map(({ row, record, issues }) => [row, record, issues.map(({ field, code }) => [field, code])]), [
    [2, null, [["row", "type"]]],
    [3, invalidCustomer, [["name", "required"], ["region", "value"]]],
  ]);
  assert.deepEqual(result.rejected.orders[0].issues.map(({ field, code }) => [field, code]), [
    ["customerId", "value"], ["units", "type"], ["shipDate", "value"], ["service", "required"],
  ]);
});

test("rejects every duplicate and distinguishes a missing customer from a rejected customer", () => {
  const result = validateBatch([customer, { ...customer, name: null }], [
    order,
    { ...order, customerId: "CUS-9999" },
    { ...order, id: "ORD-0002" },
  ]);
  assert.deepEqual(result.accepted, { customers: [], orders: [] });
  assert.deepEqual(result.rejected.customers.map(({ issues }) => issues.map(({ code }) => code)), [
    ["duplicate"], ["required", "duplicate"],
  ]);
  assert.deepEqual(result.rejected.orders.map(({ issues }) => issues.map(({ code }) => code)), [
    ["duplicate", "customer-rejected"], ["duplicate", "customer-missing"], ["customer-rejected"],
  ]);
});

test("rejects malformed files, oversized batches, excessive depth and unsupported numbers", () => {
  assert.throws(() => readRows(Buffer.from("[}"), "Input"), /valid UTF-8 JSON/);
  assert.throws(() => readRows(Buffer.of(91, 34, 0xff, 34, 93), "Input"), /valid UTF-8 JSON/);
  assert.throws(() => readRows(encode({}), "Input"), /JSON array/);
  assert.throws(() => readRows(Buffer.alloc(maxFileBytes + 1), "Input"), /500 KB/);
  assert.equal(readRows(encode(Array(maxRows).fill(null)), "Input").length, maxRows);
  assert.throws(() => readRows(encode(Array(maxRows + 1).fill(null)), "Input"), /2,000 rows/);
  assert.throws(() => readRows(Buffer.from("[".repeat(25) + "]".repeat(25)), "Input"), /24 levels/);
  assert.throws(() => readRows(Buffer.from("[1e999]"), "Input"), /outside the supported range/);
});

test("rejects integer magnitudes that can round and keeps the safe boundary, decimals and string IDs", () => {
  const input = (id) => Buffer.from(`[{"id":"CUS-0001","name":"Orchard Wholesale","region":"East","extra":{"id":${id},"rate":1.25}}]`);
  for (const id of ["9007199254740992", "9007199254740993", "-9007199254740993"]) {
    assert.throws(() => readRows(input(id), "Customers JSON"), /outside the supported range/);
  }
  for (const [value, expected] of [["9007199254740991", Number.MAX_SAFE_INTEGER], ["\"9007199254740993\"", "9007199254740993"]]) {
    const result = validateBatch(readRows(input(value), "Customers JSON"), [order]);
    assert.equal(result.pass, true);
    assert.deepEqual(result.accepted.customers[0].extra, { id: expected, rate: 1.25 });
  }
});

test("summary contains only version, decisions and counts tied to the exact input bytes", async () => {
  const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
  const report = validateBatch(customers, orders);
  const summary = await summarizeBatch(report, sample);
  assert.deepEqual(summary, {
    rulesVersion: 1,
    pass: false,
    inputs: {
      customers: { sha256: hash(sample.customers), accepted: 9, rejected: 5 },
      orders: { sha256: hash(sample.orders), accepted: 12, rejected: 8 },
    },
  });
  assert.equal(asJson(await summarizeBatch(report, sample)), asJson(summary));

  const changed = { ...sample, customers: Buffer.concat([sample.customers, Buffer.from(" ")]) };
  assert.deepEqual(readRows(changed.customers, "Customers JSON"), customers);
  assert.notEqual(hash(changed.customers), summary.inputs.customers.sha256);
  assert.deepEqual(await summarizeBatch(report, changed), {
    ...summary,
    inputs: { ...summary.inputs, customers: { ...summary.inputs.customers, sha256: hash(changed.customers) } },
  });
});

test("CLI reports deterministic results and fails the gate when rows are rejected", () => {
  const first = runCli(customersFile, ordersFile);
  const second = runCli(customersFile, ordersFile);
  assert.equal(first.status, 1, first.stderr);
  assert.equal(first.stdout, asJson(validateBatch(customers, orders)));
  assert.equal(second.status, 1, second.stderr);
  assert.equal(second.stdout, first.stdout);
});

test("CLI separates a clean batch from invalid arguments and files", () => {
  const accepted = runCli("test/clean-customers.json", "test/clean-orders.json");
  assert.equal(accepted.status, 0, accepted.stderr);
  assert.equal(JSON.parse(accepted.stdout).pass, true);
  const invalid = runCli("package.json", ordersFile);
  assert.equal(invalid.status, 2);
  assert.equal(invalid.stdout, "");
  assert.match(invalid.stderr, /Customers JSON must contain a JSON array/);
  const usage = runCli(customersFile);
  assert.equal(usage.status, 2);
  assert.match(usage.stderr, /Usage/);
});

test("CLI --summary shares the summary encoder and preserves exit codes", async () => {
  const rejected = runCli("--summary", customersFile, ordersFile);
  assert.equal(rejected.status, 1, rejected.stderr);
  assert.equal(rejected.stdout, asJson(await summarizeBatch(validateBatch(customers, orders), sample)));
  const accepted = runCli("--summary", "test/clean-customers.json", "test/clean-orders.json");
  assert.equal(accepted.status, 0, accepted.stderr);
  assert.equal(JSON.parse(accepted.stdout).pass, true);
  const invalid = runCli("--summary", "package.json", ordersFile);
  assert.equal(invalid.status, 2);
  assert.equal(invalid.stdout, "");
  assert.match(invalid.stderr, /Customers JSON must contain a JSON array/);
});
