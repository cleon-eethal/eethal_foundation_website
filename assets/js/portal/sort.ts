/** Sorting for the report tables. */

export interface Sort { column: string; descending: boolean }
type Value = string | number | null;

/** A new column starts with A to Z for text, and with the largest or latest for numbers and dates. The same column again reverses. */
export function nextSort(current: Sort, column: string, largestFirst: boolean): Sort {
  return { column, descending: current.column === column ? !current.descending : largestFirst };
}

/** A sorted copy. Blanks always go last, and rows that tie keep the order they came in. */
export function sortRows<T>(rows: T[], value: (row: T) => Value, descending: boolean): T[] {
  const blank = (v: Value) => v === null || v === "";
  return [...rows].sort((a, b) => {
    const [x, y] = [value(a), value(b)];
    if (blank(x) || blank(y)) return Number(blank(x)) - Number(blank(y));
    const order = typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y), "en", { numeric: true, sensitivity: "base" });
    return descending ? -order : order;
  });
}
