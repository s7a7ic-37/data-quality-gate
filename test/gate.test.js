import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { asJson, maxFileBytes, maxRows, readRows, validateBatch } from "../web/gate.js";

const encode = (value) => Buffer.from(JSON.stringify(value));
const rootUrl = new URL("../", import.meta.url);
const root = fileURLToPath(rootUrl);
const customersFile = "web/sample/customers.json";
const ordersFile = "web/sample/orders.json";
const customers = readRows(readFileSync(new URL(customersFile, rootUrl)), "Customers JSON");
const orders = readRows(readFileSync(new URL(ordersFile, rootUrl)), "Orders JSON");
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
