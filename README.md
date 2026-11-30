# Data Quality Gate

Check a batch of customers and orders before importing it. Review problems by file and row, then download the accepted records or the full list of rejected rows. The sample batch represents a fictional food distributor.

[Live demo](https://data-quality.artemislab.co.uk/)

The check requires valid field types, complete records and unique IDs. An order passes only if its customer passes the same batch. Every occurrence of a duplicated ID is rejected. The browser and CLI run the same rules on UTF-8 JSON arrays of up to 2,000 rows and 500 KB per file.

Use strings for integers outside JavaScript’s safe range, such as 64-bit reference numbers.

## Run the interface

```sh
python -m http.server 4240 --bind 127.0.0.1 --directory web
```

Open [localhost](http://127.0.0.1:4240). The sample loads on open and shows 21 accepted and 13 rejected rows. You can also check your own files. Files are processed in the browser and stay on your device.

After checking a batch, open **Compare with an earlier run** and choose a downloaded summary. The comparison shows totals and affected rows by rule for each dataset. Older summaries can be compared by totals.

## Check a batch in a script

Use Node.js 24 or newer. The CLI writes JSON to standard output and exits with `0` for a clean batch, `1` when any row is rejected or `2` when input cannot be read or parsed. The command below exits with `1` for the sample.

```sh
node scripts/check.js web/sample/customers.json web/sample/orders.json
npm test
```

**Download summary** and `--summary` give the same rules version, SHA-256 input hashes, decision and counts for the exact same file bytes. Each rule counts an affected row once. The summary contains only the dataset roles and validation results.

```sh
node scripts/check.js --summary web/sample/customers.json web/sample/orders.json
```

Use `--compare` with a saved summary to get the same per-dataset comparison as the browser. Older summaries compare totals and return `changes: null`. Exit codes still reflect the current batch. An invalid earlier summary exits with `2`.

```sh
node scripts/check.js --compare earlier-summary.json customers.json orders.json
```
