export type Row = Record<string, unknown>;
function cell(value: unknown) {
  if (value == null) return "";
  return typeof value === "object" ? JSON.stringify(value) : String(value);
}
function csv(value: string) {
  const safe = /^[\t\r\n]|^\s*[=+@\-＝＋＠－]/u.test(value) ? `'${value}` : value;
  return `"${safe.replaceAll('"', '""')}"`;
}
export function render(rows: Row[], format: string) {
  if (format === "json") return JSON.stringify(rows, null, 2);
  const columns = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  const cells = [columns, ...rows.map((r) => columns.map((k) => cell(r[k])))];
  if (format === "csv") return cells.map((row) => row.map(csv).join(",")).join("\r\n");
  if (!rows.length) return "No completed bars";
  const widths = columns.map((key, i) =>
    cells.reduce((n, row) => Math.max(n, row[i].length), key.length),
  );
  return cells
    .map((row) =>
      row
        .map((v, i) => v.padEnd(widths[i]))
        .join("  ")
        .trimEnd(),
    )
    .join("\n");
}
