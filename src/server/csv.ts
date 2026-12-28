type Cell = string | number;

/** CSV that Excel opens correctly. Text that looks like a formula is kept as text. */
export function toCsv(header: string[], rows: Cell[][]): string {
  const cell = (value: Cell) => {
    let s = String(value);
    if (typeof value === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
  };
  return '\uFEFF' + [header, ...rows].map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n';
}
