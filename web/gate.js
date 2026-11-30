export const maxFileBytes = 500_000;
export const maxRows = 2_000;
export const maxSummaryBytes = 4_096;
// Bump when the validation rules change.
const rulesVersion = 1;
const roles = ["customers", "orders"];
const fieldRules = ["required", "type", "value", "duplicate"];
const issueRules = {
  customers: fieldRules,
  orders: [...fieldRules, "customer-missing", "customer-rejected"],
};

const customerId = /^CUS-\d{4}$/;
const orderId = /^ORD-\d{4}$/;
const regions = new Set(["North", "Midlands", "East", "South", "West"]);
const services = new Set(["standard", "priority"]);

const customerFields = [
  ["id", "string", (value) => customerId.test(value), "Use CUS- followed by four digits."],
  ["name", "string", (value) => value.length <= 100, "Use a name of at most 100 characters."],
  ["region", "string", (value) => regions.has(value), "Use North, Midlands, East, South or West."]
];

const orderFields = [
  ["id", "string", (value) => orderId.test(value), "Use ORD- followed by four digits."],
  ["customerId", "string", (value) => customerId.test(value), "Use CUS- followed by four digits."],
  ["units", "number", (value) => Number.isSafeInteger(value) && value >= 1 && value <= 10_000,
    "Use a whole number from 1 to 10,000."],
  ["shipDate", "string", isCalendarDate, "Use a real calendar date in YYYY-MM-DD format."],
  ["service", "string", (value) => services.has(value), "Use standard or priority."]
];

function isCalendarDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value);
  return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}

export function readRows(bytes, name) {
  if (bytes.byteLength > maxFileBytes) throw new Error(`${name} exceeds 500 KB.`);
  let rows;
  try {
    rows = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw new Error(`${name} must contain valid UTF-8 JSON.`);
  }
  if (!Array.isArray(rows)) throw new Error(`${name} must contain a JSON array.`);
  if (rows.length > maxRows) throw new Error(`${name} exceeds 2,000 rows.`);

  // Keep input and exported JSON within the same numeric and nesting limits.
  const pending = [[rows, 0]];
  while (pending.length) {
    const [value, depth] = pending.pop();
    if (typeof value === "number" && (!Number.isFinite(value) || Math.abs(value) > Number.MAX_SAFE_INTEGER)) {
      throw new Error(`${name} contains a number outside the supported range.`);
    }
    if (value === null || typeof value !== "object") continue;
    if (depth >= 24) throw new Error(`${name} exceeds 24 levels of nesting.`);
    for (const child of Object.values(value)) pending.push([child, depth + 1]);
  }
  return rows;
}

function countsById(rows, pattern) {
  const counts = new Map();
  for (const row of rows) {
    const id = row?.id;
    if (typeof id === "string" && pattern.test(id)) {
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
  }
  return counts;
}

function checkFields(record, fields, counts) {
  if (record === null || Array.isArray(record) || typeof record !== "object") {
    return [{ field: "row", code: "type", message: "This row must be a JSON object." }];
  }
  const issues = [];
  for (const [field, type, valid, message] of fields) {
    const value = record[field];
    if (!Object.hasOwn(record, field) || value == null || (typeof value === "string" && !value.trim())) {
      issues.push({ field, code: "required", message: "This field is required." });
    } else if (typeof value !== type) {
      issues.push({ field, code: "type", message: `Expected a ${type}.` });
    } else if (!valid(value)) {
      issues.push({ field, code: "value", message });
    }
  }
  if (counts.get(record.id) > 1) {
    issues.push({ field: "id", code: "duplicate", message: "This ID appears more than once in the file." });
  }
  return issues;
}

export function validateBatch(customers, orders) {
  const accepted = { customers: [], orders: [] };
  const rejected = { customers: [], orders: [] };
  const customerCounts = countsById(customers, customerId);
  const orderCounts = countsById(orders, orderId);
  const acceptedCustomerIds = new Set();

  customers.forEach((record, index) => {
    const issues = checkFields(record, customerFields, customerCounts);
    if (issues.length) {
      rejected.customers.push({ row: index + 1, record, issues });
    } else {
      accepted.customers.push(record);
      acceptedCustomerIds.add(record.id);
    }
  });

  orders.forEach((record, index) => {
    const issues = checkFields(record, orderFields, orderCounts);
    const id = record?.customerId;
    if (typeof id === "string" && customerId.test(id) && !acceptedCustomerIds.has(id)) {
      issues.push(customerCounts.has(id)
        ? { field: "customerId", code: "customer-rejected", message: "This customer has errors in customers.json." }
        : { field: "customerId", code: "customer-missing", message: "This customer ID is missing from customers.json." });
    }
    if (issues.length) rejected.orders.push({ row: index + 1, record, issues });
    else accepted.orders.push(record);
  });

  const pass = rejected.customers.length + rejected.orders.length === 0;
  return { pass, accepted, rejected };
}

export function asJson(value) {
  return `${JSON.stringify(value, null, 2)}\n`;
}

export async function summarizeBatch(report, inputBytes) {
  const inputs = await Promise.all(roles.map(async (role) => {
    const digest = await crypto.subtle.digest("SHA-256", inputBytes[role]);
    const sha256 = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
    const issueCounts = Object.fromEntries(issueRules[role].map(code => [code, 0]));
    for (const row of report.rejected[role]) {
      for (const code of new Set(row.issues.map(issue => issue.code))) issueCounts[code]++;
    }
    return [role, {
      sha256,
      accepted: report.accepted[role].length,
      rejected: report.rejected[role].length,
      issueCounts,
    }];
  }));
  return { rulesVersion, pass: report.pass, inputs: Object.fromEntries(inputs) };
}

function hasKeys(value, keys) {
  return value !== null && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

const isCount = (value, max) => Number.isInteger(value) && value >= 0 && value <= max;

export function readSummary(bytes) {
  if (bytes.byteLength > maxSummaryBytes) throw new Error("Earlier summary exceeds 4 KB.");
  let summary;
  try {
    summary = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw new Error("Earlier summary must contain valid UTF-8 JSON.");
  }
  const invalid = new Error("Choose a valid Data Quality Gate summary.");
  if (!hasKeys(summary, ["rulesVersion", "pass", "inputs"]) || !hasKeys(summary.inputs, roles)) throw invalid;
  if (summary.rulesVersion !== rulesVersion) throw new Error("Earlier summary uses a different rules version.");

  const detailed = roles.some(role => Object.hasOwn(summary.inputs[role] ?? {}, "issueCounts"));
  const fields = detailed ? ["sha256", "accepted", "rejected", "issueCounts"] : ["sha256", "accepted", "rejected"];
  for (const role of roles) {
    const input = summary.inputs[role];
    if (!hasKeys(input, fields) || typeof input.sha256 !== "string" || input.sha256.length !== 64 || !/^[a-f0-9]{64}$/.test(input.sha256) ||
        !isCount(input.accepted, maxRows) || !isCount(input.rejected, maxRows - input.accepted)) throw invalid;
    if (detailed) {
      const counts = input.issueCounts;
      if (!hasKeys(counts, issueRules[role]) || !Object.values(counts).every(count => isCount(count, input.rejected)) ||
          Object.values(counts).reduce((total, count) => total + count, 0) < input.rejected) throw invalid;
    }
  }
  const allAccepted = roles.every(role => summary.inputs[role].rejected === 0);
  if (summary.pass !== allAccepted) throw invalid;
  return summary;
}

export function compareSummaries(earlier, current) {
  return roles.map(role => {
    const before = earlier.inputs[role];
    const after = current.inputs[role];
    const changes = before.issueCounts ? issueRules[role].flatMap(code => {
      const previous = before.issueCounts[code];
      const count = after.issueCounts[code];
      return previous === count ? [] : [{ code, previous, count }];
    }) : null;
    return { role, before, after, changes };
  });
}
