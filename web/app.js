import { asJson, compareSummaries, maxFileBytes, maxSummaryBytes, readRows, readSummary, summarizeBatch, validateBatch } from "./gate.js";

const byId = (id) => document.getElementById(id);
const datasets = ["customers", "orders"];
const inputs = datasets.map((name) => byId(`${name}-file`));
const result = byId("result");
const review = byId("review");
const status = byId("status");
const findings = byId("findings");
const fileFilter = byId("file-filter");
const comparison = byId("comparison");
const earlierFile = byId("earlier-file");
const comparisonStatus = byId("comparison-status");
const comparisonOutput = byId("comparison-output");
const ruleLabels = {
  required: "Missing field", type: "Wrong type", value: "Invalid value", duplicate: "Duplicate ID",
  "customer-missing": "Missing customer", "customer-rejected": "Rejected customer",
};
const pageSize = 12;
let revision = 0;
let comparisonRequest = 0;
let report;
let summary;
let page = 0;

function showStatus(message, state = "idle") {
  status.textContent = message;
  status.dataset.state = state;
}

function clearResult() {
  report = undefined;
  summary = undefined;
  result.hidden = true;
  review.hidden = true;
  findings.replaceChildren();
  comparisonRequest++;
  comparison.hidden = true;
  comparison.open = false;
  earlierFile.value = "";
  comparisonStatus.textContent = "";
  comparisonOutput.replaceChildren();
}

async function loadSample(name) {
  const response = await fetch(`sample/${name}.json`);
  if (!response.ok) throw new Error("The sample batch could not be loaded. Try again or choose two files.");
  return response.arrayBuffer();
}

async function loadFile(file, name) {
  if (file.size > maxFileBytes) throw new Error(`${name}.json exceeds 500 KB.`);
  return file.arrayBuffer();
}

async function checkBatch(source, load) {
  const current = ++revision;
  clearResult();
  showStatus(`Checking ${source.toLowerCase()}…`);
  try {
    const customersBytes = await load("customers", 0);
    const customers = readRows(customersBytes, "customers.json");
    const ordersBytes = await load("orders", 1);
    const orders = readRows(ordersBytes, "orders.json");
    if (current !== revision) return;
    const nextReport = validateBatch(customers, orders);
    const nextSummary = globalThis.crypto?.subtle
      ? await summarizeBatch(nextReport, { customers: customersBytes, orders: ordersBytes }).catch(() => undefined)
      : undefined;
    if (current !== revision) return;
    report = nextReport;
    summary = nextSummary;
    showResult(source);
  } catch (error) {
    if (current === revision) showStatus(error.message, "error");
  }
}

function showResult(source) {
  const accepted = report.accepted.customers.length + report.accepted.orders.length;
  const rejected = report.rejected.customers.length + report.rejected.orders.length;
  byId("accepted-count").textContent = accepted.toLocaleString("en-GB");
  byId("rejected-count").textContent = rejected.toLocaleString("en-GB");
  for (const name of datasets) {
    byId(`accepted-${name}`).textContent = report.accepted[name].length.toLocaleString("en-GB");
    byId(`rejected-${name}`).textContent = report.rejected[name].length.toLocaleString("en-GB");
  }
  const message = report.pass ? "Passed all checks" : "Needs review";
  showStatus(`${message} · ${source}`, report.pass ? "pass" : "hold");
  byId("export-summary").hidden = !summary;
  comparison.hidden = !summary;
  result.hidden = false;
  review.hidden = false;
  fileFilter.value = "all";
  page = 0;
  showFindings();
}

function findingItem(name, finding) {
  const item = document.createElement("li");
  const header = document.createElement("h3");
  const id = finding.record?.id;
  const label = typeof id === "string" && id ? ` · ${id.slice(0, 50)}` : "";
  header.textContent = `${name}.json · Row ${finding.row}${label}`;

  const errors = document.createElement("ul");
  for (const issue of finding.issues) {
    const line = document.createElement("li");
    const field = document.createElement("code");
    field.textContent = issue.field;
    line.append(field, ` ${issue.message}`);
    errors.append(line);
  }

  const details = document.createElement("details");
  const toggle = document.createElement("summary");
  toggle.textContent = "View input row";
  const preview = document.createElement("pre");
  const json = asJson(finding.record);
  preview.textContent = json.length > 1_200 ? `${json.slice(0, 1_200)}\n…` : json;
  details.append(toggle, preview);
  item.append(header, errors, details);
  return item;
}

function showFindings() {
  const selected = fileFilter.value === "all" ? datasets : [fileFilter.value];
  const rows = selected.flatMap((name) => report.rejected[name].map((finding) => [name, finding]));
  const pages = Math.ceil(rows.length / pageSize);
  byId("row-count").textContent = `${rows.length.toLocaleString("en-GB")} ${rows.length === 1 ? "row" : "rows"} in this view`;
  byId("empty-rows").hidden = rows.length > 0;
  findings.replaceChildren(...rows.slice(page * pageSize, (page + 1) * pageSize)
    .map(([name, finding]) => findingItem(name, finding)));
  byId("pagination").hidden = pages < 2;
  byId("previous-page").disabled = page === 0;
  byId("next-page").disabled = page >= pages - 1;
  byId("page-label").textContent = pages ? `Page ${page + 1} of ${pages}` : "";
}

function movePage(offset) {
  page += offset;
  showFindings();
  byId("review-heading").focus();
}

function download(kind) {
  const data = kind === "summary" ? summary : report?.[kind];
  if (!data) return;
  const url = URL.createObjectURL(new Blob([asJson(data)], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = kind === "summary" ? "validation-summary.json" : `${kind}-rows.json`;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

function comparedRole({ role, before, after, changes }) {
  const group = document.createElement("section");
  const heading = document.createElement("h3");
  heading.textContent = role === "customers" ? "Customers" : "Orders";
  const totals = document.createElement("p");
  totals.textContent = `Accepted ${before.accepted} → ${after.accepted} · Rejected ${before.rejected} → ${after.rejected}`;
  group.append(heading, totals);
  if (changes?.length) {
    const list = document.createElement("ul");
    for (const { code, previous, count } of changes) {
      const item = document.createElement("li");
      let change = count > previous ? "Increased" : "Decreased";
      if (previous === 0) change = "New";
      if (count === 0) change = "Resolved";
      item.textContent = `${ruleLabels[code]} · ${previous} → ${count} · ${change}`;
      list.append(item);
    }
    group.append(list);
  } else if (changes) {
    const unchanged = document.createElement("p");
    unchanged.textContent = "No rule count changes.";
    group.append(unchanged);
  }
  return group;
}

earlierFile.addEventListener("change", async () => {
  const request = ++comparisonRequest;
  const current = summary;
  const file = earlierFile.files[0];
  comparisonOutput.replaceChildren();
  comparisonStatus.textContent = "";
  if (!file || !current) return;

  comparisonStatus.textContent = "Reading earlier summary…";
  try {
    if (file.size > maxSummaryBytes) throw new Error("Earlier summary exceeds 4 KB.");
    const earlier = readSummary(await file.arrayBuffer());
    if (request !== comparisonRequest) return;
    const roles = compareSummaries(earlier, current);
    comparisonStatus.textContent = roles[0].changes === null
      ? "Earlier summary loaded. Earlier rule counts are unavailable."
      : "Earlier → current. Rule counts show affected rows.";
    comparisonOutput.replaceChildren(...roles.map(comparedRole));
  } catch (error) {
    if (request === comparisonRequest) comparisonStatus.textContent = error.message;
  }
});

byId("batch-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const files = inputs.map((input) => input.files[0]);
  if (files.every(Boolean)) checkBatch("Your files", (name, index) => loadFile(files[index], name));
});
for (const input of inputs) {
  input.addEventListener("change", () => {
    ++revision;
    clearResult();
    const hasBoth = inputs.every((fileInput) => fileInput.files.length > 0);
    byId("check-files").disabled = !hasBoth;
    showStatus(hasBoth ? "Both files selected. Check files to see results." : "Select both files to check your batch.");
  });
}

function runSample() {
  for (const input of inputs) input.value = "";
  byId("check-files").disabled = true;
  checkBatch("Sample batch", loadSample);
}

byId("run-sample").addEventListener("click", runSample);
byId("export-accepted").addEventListener("click", () => download("accepted"));
byId("export-rejected").addEventListener("click", () => download("rejected"));
byId("export-summary").addEventListener("click", () => download("summary"));
fileFilter.addEventListener("change", () => { page = 0; showFindings(); });
byId("previous-page").addEventListener("click", () => movePage(-1));
byId("next-page").addEventListener("click", () => movePage(1));

runSample();
