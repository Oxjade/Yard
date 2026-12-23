/** The Control Center's CSV files. Pure, so the reports that use it stay testable without a server. */
type Cell = string | number | null

/**
 * One cell: quoted when needed; text that starts like a formula (= + - @, or a tab or line end
 * before one) is defused, so a spreadsheet never runs what a shopper typed.
 */
export function csvCell(v: Cell): string {
  if (v === null) return ""
  let s = String(v)
  if (typeof v === "string" && /^[=+\-@\t\r\n]/.test(s)) s = `'${s}`
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

/** A file: the header row first, CRLF line ends, UTF-8. */
export function csvOf(header: readonly string[], rows: readonly (readonly Cell[])[]): string {
  return [header.join(","), ...rows.map((r) => r.map(csvCell).join(","))].join("\r\n") + "\r\n"
}

export const csvResponse = (text: string, filename: string) =>
  new Response(text, { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${filename}"` } })
