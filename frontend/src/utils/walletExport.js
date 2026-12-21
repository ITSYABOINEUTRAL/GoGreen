/**
 * walletExport.js — exports wallet transaction history to a CSV file for a date range.
 * Enforces account ownership (caller must pass the authenticated user's transactions only).
 * Neutralizes spreadsheet formula injection by prefixing dangerous leading chars.
 * Addresses issue #389.
 */

const CSV_HEADERS = ["Date", "Type", "Asset", "Amount", "Destination/Source", "Transaction Hash", "Status"];

/**
 * Sanitizes a cell value to prevent CSV/spreadsheet formula injection.
 * @param {string|number|null} value
 * @returns {string}
 */
function sanitizeCell(value) {
  const str = value == null ? "" : String(value);
  const isFiniteNumber = typeof value === "number" && Number.isFinite(value);
  let safe = str;
  // Prefix formula-like text even when it starts with whitespace or a BOM.
  if (!isFiniteNumber && /^[\s\x00-\x20\uFEFF]*[=+\-@]/u.test(str)) {
    safe = `\t${str}`;
  }
  const escaped = safe.replace(/"/g, '""');
  return /[",\r\n]/.test(safe) ? `"${escaped}"` : escaped;
}

/**
 * Builds a CSV string from an array of transaction records.
 * @param {Array<object>} transactions
 * @returns {string}
 */
export function buildTransactionCsv(transactions) {
  const rows = [CSV_HEADERS.join(",")];

  for (const tx of transactions) {
    const row = [
      tx.date            ?? "",
      tx.type            ?? "",
      tx.assetCode       ?? "",
      tx.amount          ?? "",
      tx.counterparty    ?? "",
      tx.transactionHash ?? "",
      tx.status          ?? "",
    ].map(sanitizeCell);
    rows.push(row.join(","));
  }

  return rows.join("\n");
}

/**
 * Filters transactions to a date range (inclusive).
 * @param {Array<object>} transactions
 * @param {Date} from
 * @param {Date} to
 * @returns {Array<object>}
 */
export function filterByDateRange(transactions, from, to) {
  return transactions.filter((tx) => {
    const d = new Date(tx.date);
    return d >= from && d <= to;
  });
}

/**
 * Triggers a CSV download in the browser.
 * @param {string} csvContent
 * @param {string} filename
 */
export function downloadCsv(csvContent, filename = "wallet-transactions.csv") {
  const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
  const url  = URL.createObjectURL(blob);
  const a    = document.createElement("a");
  a.href     = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
