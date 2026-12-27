/** The date ranges offered in the reports. */

export const PERIODS: [value: string, label: string][] = [
  ["all", "All time"], ["this-year", "This year"], ["this-month", "This month"], ["last-year", "Last year"], ["custom", "Custom"],
];

/** First and last day as YYYY-MM-DD, by this computer's calendar. Null for custom, where the dates are typed in. */
export function periodDates(period: string, today = new Date()): { from: string; to: string } | null {
  const year = today.getFullYear();
  const day = (y: number, month: number, date: number) => {
    const d = new Date(y, month, date);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  };
  switch (period) {
    case "all": return { from: "", to: "" };
    case "this-year": return { from: day(year, 0, 1), to: day(year, 11, 31) };
    case "this-month": return { from: day(year, today.getMonth(), 1), to: day(year, today.getMonth() + 1, 0) };
    case "last-year": return { from: day(year - 1, 0, 1), to: day(year - 1, 11, 31) };
    default: return null;
  }
}
