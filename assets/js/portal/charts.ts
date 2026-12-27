/** Charts of the hours that match the filters. Every chart can also be read as a table. */

import { LINK, button, el, hours, table, type Child } from "./ui.ts";
import { allPeriods, histogram, sumBy, ticks, type ChartRow } from "./chart-data.ts";

interface Person { id: string; name: string; minutes: number | null }
interface Team { id: string | null; organization: string | null; name: string | null; activity: string | null; minutes: number | null }

export interface ChartInput {
  rows: ChartRow[];
  people: Person[];
  teams: Team[];
  /** Every organization, not only those that match, so that filtering never changes a color. */
  organizations: string[];
  openPerson: (person: Person) => void;
  chooseTeam: (id: string) => void;
  chooseActivity: (activity: string) => void;
}

const BRAND = "#741f8a";
const INK = "#374151";
const MUTED = "#666666";
const GRID = "#e7e7e7";
const BASELINE = "#c2c2c2";
const GRAY = "#9ca3af"; // no valid team, or more organizations than colors
// In an order whose neighbors stay apart for color-blind readers. Brand purple is kept for charts that are not about organizations.
const ORGANIZATION_COLORS = ["#257de0", "#f47230", "#00b894", "#f2a600", "#ee7fac", "#008a17", "#ec4647"];
const HEAT = [[241, 230, 244], [76, 18, 88]]; // least to most
const TOP = 10;
const NO_TEAM = "No valid team";

const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
const short = (minutes: number) => `${(minutes / 60).toLocaleString("en-US", { maximumFractionDigits: minutes < 600 ? 1 : 0 })} h`;
const people = (count: number) => `${count} volunteer${count === 1 ? "" : "s"}`;

function periodName(period: string, long = false): string {
  const month = period.length === 7;
  const date = new Date(month ? `${period}-01` : period);
  const style: Intl.DateTimeFormatOptions = month ? { month: long ? "long" : "short", year: long ? "numeric" : "2-digit" } : { month: "short", day: "numeric", ...(long && { year: "numeric", weekday: "short" }) };
  return date.toLocaleDateString("en-US", { ...style, timeZone: "UTC" });
}

type Attributes = Record<string, string | number>;

function svg(tag: string, attributes: Attributes = {}, ...children: Child[]): SVGElement {
  const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, String(value));
  node.append(...children);
  return node;
}

const label = (text: string, x: number, y: number, more: Attributes = {}) =>
  svg("text", { x, y, fill: MUTED, "font-size": 12, "dominant-baseline": "middle", ...more }, text);

/** A bar standing on the baseline, with a rounded top. */
function column(x: number, top: number, width: number, bottom: number, fill: string, rounded = true): SVGElement {
  const r = rounded ? Math.min(4, width / 2, bottom - top) : 0;
  return svg("path", { fill, d: `M${x} ${bottom}V${top + r}q0 ${-r} ${r} ${-r}h${width - 2 * r}q${r} 0 ${r} ${r}V${bottom}z` });
}

function swatch(color: string): HTMLElement {
  const node = el("span", "inline-block h-3 w-3 shrink-0 rounded-sm");
  node.style.background = color;
  return node;
}

// ---- Tooltip

type Tip = { title: string; lines: { value: string; name: string; color?: string }[] };
const tooltip = el("div", "pointer-events-none fixed z-50 hidden max-w-xs rounded-md border border-gray-200 bg-white px-3 py-2 text-sm shadow-lg");
tooltip.setAttribute("role", "tooltip");

function showTip({ title, lines }: Tip, x: number, y: number): void {
  if (!tooltip.isConnected) document.body.append(tooltip);
  tooltip.replaceChildren(el("div", "text-xs text-gray-600", title), ...lines.map(({ value, name, color }) => {
    const key = el("span", "inline-block h-0.5 w-3 shrink-0");
    if (color) key.style.background = color;
    return el("div", "flex items-center gap-2", ...(color ? [key] : []), el("strong", "whitespace-nowrap text-gray-900", value), el("span", "text-gray-600", name));
  }));
  tooltip.classList.remove("hidden");
  const { width, height } = tooltip.getBoundingClientRect();
  tooltip.style.left = `${Math.max(4, x + 14 + width > innerWidth ? x - width - 14 : x + 14)}px`;
  tooltip.style.top = `${Math.max(4, y + 14 + height > innerHeight ? y - height - 14 : y + 14)}px`;
}
/** Also call this when the charts are replaced, or a tooltip could stay behind. */
export const hideTip = () => tooltip.classList.add("hidden");

/** Show details on hover, and on keyboard focus where the mark can be reached with Tab. */
function describe<T extends Element>(node: T, tip: Tip, focusable = false): T {
  node.addEventListener("pointermove", (event) => showTip(tip, (event as PointerEvent).clientX, (event as PointerEvent).clientY));
  node.addEventListener("pointerleave", hideTip);
  if (focusable) {
    node.setAttribute("tabindex", "0");
    node.setAttribute("role", "img");
    node.setAttribute("aria-label", `${tip.title}: ${tip.lines.map((l) => `${l.value} ${l.name}`).join(", ")}`);
    node.addEventListener("focus", () => {
      const box = node.getBoundingClientRect();
      showTip(tip, box.right, box.top);
    });
    node.addEventListener("blur", hideTip);
  }
  return node;
}

/** Make part of a drawing work as a button. */
function clickable<T extends Element>(node: T, name: string, action: () => void): T {
  node.setAttribute("tabindex", "0");
  node.setAttribute("role", "button");
  node.setAttribute("aria-label", name);
  node.classList.add("cursor-pointer", "hover:underline");
  node.addEventListener("click", action);
  node.addEventListener("keydown", (event) => {
    const { key } = event as KeyboardEvent;
    if (key !== "Enter" && key !== " ") return;
    event.preventDefault();
    action();
  });
  return node;
}

// ---- Layout

interface Chart { title: string; about: string; wide?: boolean; legend?: HTMLElement; body: HTMLElement; asTable: HTMLElement }

function section({ title, about, wide, legend, body, asTable }: Chart): HTMLElement {
  const details = el("details", "mt-3 text-sm", el("summary", "cursor-pointer text-gray-600 hover:text-eethal-600", "Show as a table"), el("div", "mt-2 max-h-80 overflow-y-auto", asTable));
  const node = el("section", `min-w-0 ${wide ? "lg:col-span-2" : ""}`, el("h2", "text-lg font-semibold text-gray-900", title), el("p", "mb-3 text-sm text-gray-600", about),
    ...(legend ? [legend] : []), body, details);
  node.setAttribute("aria-label", title);
  return node;
}

/** A drawing made to fit its space, and made again when that changes. Narrow screens scroll below minWidth. */
function drawing(minWidth: number, draw: (width: number) => SVGElement): HTMLElement {
  const box = el("div", "overflow-x-auto");
  let drawn = 0;
  new ResizeObserver(() => {
    const width = Math.max(minWidth, Math.floor(box.clientWidth));
    if (!box.clientWidth || width === drawn) return;
    drawn = width;
    hideTip();
    box.replaceChildren(draw(width));
  }).observe(box);
  return box;
}

const canvas = (width: number, height: number, ...children: Child[]) => svg("svg", { width, height, viewBox: `0 0 ${width} ${height}`, class: "block" }, ...children);

/** The frame shared by the charts over time: a scale, period names, and one hover area per period. */
function timeline(width: number, periods: string[], max: number, unit: string, marks: (x: (i: number) => number, y: (value: number) => number, slot: number) => Child[], tip: (period: string, i: number) => Tip): SVGElement {
  const [left, top, bottom, height] = [40, 12, 208, 236];
  const scale = ticks(max);
  const y = (value: number) => bottom - (value / scale[scale.length - 1]) * (bottom - top);
  const slot = (width - left) / periods.length;
  const x = (i: number) => left + (i + 0.5) * slot;
  const every = Math.ceil(50 / slot);
  return canvas(width, height,
    ...scale.flatMap((value) => [
      svg("line", { x1: left, x2: width, y1: y(value), y2: y(value), stroke: value ? GRID : BASELINE }),
      label(value === scale[scale.length - 1] ? `${value} ${unit}`.trim() : String(value), left - 6, y(value), { "text-anchor": "end" }),
    ]),
    ...marks(x, y, slot),
    ...periods.flatMap((period, i) => (i % every ? [] : [label(periodName(period), x(i), bottom + 16, { "text-anchor": "middle" })])),
    ...periods.map((period, i) => describe(svg("rect", { x: x(i) - slot / 2, y: top, width: slot, height: bottom - top, fill: "#111827", class: "opacity-0 hover:opacity-5 focus:opacity-10 focus:outline-none" }), tip(period, i), true)));
}

// ---- Charts

export function charts(input: ChartInput): HTMLElement {
  const { rows, teams } = input;
  if (!rows.length) return el("p", "p-6 text-gray-600", "No hours match these filters.");

  const periods = allPeriods(rows);
  const daily = periods[0].length === 10;
  const each = daily ? "day" : "month";
  const colorOf = (organization: string | null) => ORGANIZATION_COLORS[input.organizations.indexOf(organization ?? "")] ?? GRAY;
  const place = (organization: string | null) => (organization === null ? Infinity : input.organizations.indexOf(organization));
  const teamById = new Map(teams.map((t) => [t.id, t]));
  const organizationOf = (row: ChartRow) => teamById.get(row.team_id)?.organization ?? null;
  const organizations = [...new Set(teams.map((t) => t.organization ?? null))].sort((a, b) => place(a) - place(b) || 0);
  const teamOrder = [...teams].sort((a, b) => place(a.organization) - place(b.organization) || (b.minutes ?? 0) - (a.minutes ?? 0));
  const legend = () => el("div", "mb-2 flex flex-wrap gap-x-4 gap-y-1 text-sm text-gray-600", ...organizations.map((o) => el("span", "inline-flex items-center gap-1.5", swatch(colorOf(o)), o ?? NO_TEAM)));

  function overTime(): Chart {
    const sums = sumBy(rows, (r) => JSON.stringify([r.period, organizationOf(r)]));
    const at = (period: string, organization: string | null) => sums.get(JSON.stringify([period, organization])) ?? 0;
    const totals = periods.map((p) => sum(organizations.map((o) => at(p, o))));
    return {
      title: "Hours over time", about: `Hours each ${each}, by organization.`, wide: true, legend: legend(),
      body: drawing(280, (width) => timeline(width, periods, Math.max(...totals) / 60, "h", (x, y, slot) => {
        const bar = Math.min(24, slot * 0.7);
        return periods.flatMap((period, i) => {
          const parts = organizations.filter((o) => at(period, o));
          let below = 0;
          return parts.map((o, n) => {
            const bottom = y(below / 60) - (n ? 2 : 0); // a gap between organizations
            below += at(period, o);
            return column(x(i) - bar / 2, Math.min(bottom, y(below / 60)), bar, bottom, colorOf(o), n === parts.length - 1);
          });
        });
      }, (period, i) => ({
        title: periodName(period, true),
        lines: [{ value: short(totals[i]), name: "in total" }, ...organizations.filter((o) => at(period, o)).map((o) => ({ value: short(at(period, o)), name: o ?? NO_TEAM, color: colorOf(o) }))],
      }))),
      asTable: table([daily ? "Day" : "Month", ...organizations.map((o) => o ?? NO_TEAM), "Total"], periods.map((p, i) => [periodName(p, true), ...organizations.map((o) => hours(at(p, o))), hours(totals[i])]),
        [...organizations.map((_, i) => i + 1), organizations.length + 1]),
    };
  }

  /** Organization, team and activity side by side, joined by bands as thick as their hours. */
  function flow(): Chart {
    interface Node { name: string; minutes: number; color: string; y: number; height: number; action?: () => void }
    const node = (name: string, minutes: number, color: string, action?: () => void): Node => ({ name, minutes, color, action, y: 0, height: 0 });
    const total = (list: Team[]) => sum(list.map((t) => t.minutes ?? 0));
    const activities = [...new Set(teams.map((t) => t.activity ?? null))]
      .map((activity) => {
        const members = teamOrder.filter((t) => (t.activity ?? null) === activity);
        return { activity, minutes: total(members), position: sum(members.map((t) => teamOrder.indexOf(t))) / members.length };
      }).sort((a, b) => a.position - b.position); // beside their teams, so that fewer bands cross
    return {
      title: "Where the hours go", about: "From organization, to team, to activity. Thicker bands are more hours. Click a team or activity to see only that.", wide: true,
      body: drawing(680, (width) => {
        const [nodeWidth, gap, least] = [10, 6, 18];
        const perMinute = 300 / total(teams);
        const left = new Map(organizations.map((o) => [o, node(o ?? NO_TEAM, total(teams.filter((t) => (t.organization ?? null) === o)), colorOf(o))]));
        const middle = new Map(teamOrder.map((t) => [t, node(t.name ?? NO_TEAM, t.minutes ?? 0, colorOf(t.organization), t.id ? () => input.chooseTeam(t.id!) : undefined)]));
        const right = new Map(activities.map(({ activity, minutes }) => [activity, node(activity ?? "No activity", minutes, MUTED, activity ? () => input.chooseActivity(activity) : undefined)]));
        const columns = [left, middle, right].map((nodes) => [...nodes.values()]);
        const tall = (nodes: Node[]) => sum(nodes.map((n) => Math.max(least, n.minutes * perMinute))) + gap * (nodes.length - 1);
        const height = Math.max(...columns.map(tall));
        for (const nodes of columns) {
          let y = (height - tall(nodes)) / 2;
          for (const n of nodes) {
            n.height = Math.max(1, n.minutes * perMinute);
            const slot = Math.max(least, n.height); // room for the name beside a thin one
            n.y = y + (slot - n.height) / 2;
            y += slot + gap;
          }
        }
        const x = [150, (width - 150) / 2 + 20, width - 190];
        const used = new Map<Node, number>();
        const band = (from: Node, to: Node, column: number, team: Node, tip: Tip) => {
          const thick = team.height;
          const [start, end] = [from, to].map((n) => {
            const already = used.get(n) ?? 0;
            // Teams have a band on each side, both as tall as the team.
            if (n !== team) used.set(n, already + thick);
            return n.y + (n === team ? 0 : already);
          });
          const [x1, x2] = [x[column] + nodeWidth, x[column + 1]];
          const bend = (x1 + x2) / 2;
          return describe(svg("path", { fill: team.color, class: "opacity-30 hover:opacity-60",
            d: `M${x1} ${start}C${bend} ${start} ${bend} ${end} ${x2} ${end}V${end + thick}C${bend} ${end + thick} ${bend} ${start + thick} ${x1} ${start + thick}z` }), tip);
        };
        const bands = teamOrder.flatMap((t) => {
          const team = middle.get(t)!;
          const [organization, activity] = [left.get(t.organization ?? null)!, right.get(t.activity ?? null)!];
          const tip = { title: `${organization.name} → ${team.name} → ${activity.name}`, lines: [{ value: short(team.minutes), name: "" }] };
          return [band(organization, team, 0, team, tip), band(team, activity, 1, team, tip)];
        });
        const nodes = columns.flatMap((list, c) => list.map((n) => {
          const before = c === 0;
          const text = svg("text", { x: before ? x[c] - 8 : x[c] + nodeWidth + 8, y: n.y + n.height / 2, "font-size": 12, fill: INK, "dominant-baseline": "middle", "text-anchor": before ? "end" : "start",
            stroke: "#fff", "stroke-width": 3, "stroke-linejoin": "round", "paint-order": "stroke" },
            svg("tspan", { "font-weight": 600 }, n.name), svg("tspan", { fill: MUTED, dx: 6 }, short(n.minutes)));
          const group = svg("g", {}, svg("rect", { x: x[c], y: n.y, width: nodeWidth, height: n.height, rx: Math.min(2, n.height / 2), fill: n.color }), text);
          return n.action ? clickable(group, `Show only ${n.name}, ${short(n.minutes)}`, n.action) : group;
        }));
        return canvas(width, height, ...bands, ...nodes);
      }),
      asTable: table(["Organization", "Team", "Activity", "Hours"], teamOrder.map((t) => [t.organization ?? "–", t.name ?? NO_TEAM, t.activity ?? "–", hours(t.minutes)]), [3]),
    };
  }

  function teamCalendar(): Chart {
    const sums = sumBy(rows, (r) => JSON.stringify([r.team_id, r.period]));
    const at = (team: Team, period: string) => sums.get(JSON.stringify([team.id, period])) ?? 0;
    const most = Math.max(...sums.values());
    const shade = (part: number) => `rgb(${HEAT[0].map((from, i) => Math.round(from + (HEAT[1][i] - from) * part)).join(" ")})`;
    const ramp = el("span", "inline-block h-3 w-24 rounded-sm");
    ramp.style.background = `linear-gradient(to right, ${shade(0)}, ${shade(1)})`;
    const none = swatch("#f3f4f6");
    return {
      title: "When each team was active", about: `Hours for each team, each ${each}. Darker is more. Click a team to see only that.`, wide: true,
      legend: el("div", "mb-2 flex flex-wrap items-center gap-2 text-sm text-gray-600", none, el("span", "mr-3", "No hours"), "Fewer", ramp, short(most)),
      body: drawing(560, (width) => {
        const [left, row] = [190, 26];
        const slot = (width - left) / periods.length;
        const every = Math.ceil(50 / slot);
        const bottom = teamOrder.length * row;
        return canvas(width, bottom + 24,
          ...teamOrder.flatMap((team, r) => {
            const full = team.name ?? NO_TEAM;
            const name = svg("g", {}, svg("rect", { x: 0, y: r * row + 7, width: 12, height: 12, rx: 2, fill: colorOf(team.organization) }),
              label(full.length > 25 ? `${full.slice(0, 24)}…` : full, 20, r * row + row / 2, { fill: INK }));
            describe(name, { title: team.organization ?? "", lines: [{ value: short(team.minutes ?? 0), name: full }] });
            return [team.id ? clickable(name, `Show only ${full}`, () => input.chooseTeam(team.id!)) : name,
              ...periods.map((period, i) => {
                const minutes = at(team, period);
                const gap = slot > 8 ? 2 : 1;
                return describe(svg("rect", { x: left + i * slot, y: r * row, width: slot - gap, height: row - 2, rx: Math.min(3, slot / 4), fill: minutes ? shade(minutes / most) : "#f3f4f6", class: "hover:opacity-75" }),
                  { title: `${full}, ${periodName(period, true)}`, lines: [{ value: minutes ? short(minutes) : "No hours", name: "" }] });
              })];
          }),
          ...periods.flatMap((period, i) => (i % every ? [] : [label(periodName(period), left + (i + 0.5) * slot, bottom + 14, { "text-anchor": "middle" })])));
      }),
      asTable: table(["Team", ...periods.map((p) => periodName(p))], teamOrder.map((t) => [t.name ?? NO_TEAM, ...periods.map((p) => (at(t, p) ? hours(at(t, p)) : "–"))]), periods.map((_, i) => i + 1)),
    };
  }

  function activeVolunteers(): Chart {
    const seen = new Map(periods.map((p) => [p, new Set<string>()]));
    for (const row of rows) seen.get(row.period)!.add(row.person_id);
    const counts = periods.map((p) => seen.get(p)!.size);
    return {
      title: "Active volunteers", about: `How many people volunteered each ${each}.`,
      body: drawing(280, (width) => timeline(width, periods, Math.max(...counts), "", (x, y) => {
        const line = counts.map((count, i) => `${i ? "L" : "M"}${x(i)} ${y(count)}`).join("");
        return [
          svg("path", { d: `${line}L${x(counts.length - 1)} ${y(0)}L${x(0)} ${y(0)}z`, fill: BRAND, "fill-opacity": 0.1 }),
          svg("path", { d: line, fill: "none", stroke: BRAND, "stroke-width": 2, "stroke-linejoin": "round", "stroke-linecap": "round" }),
          ...(counts.length <= 31 ? counts.map((count, i) => svg("circle", { cx: x(i), cy: y(count), r: 4, fill: BRAND, stroke: "#fff", "stroke-width": 2 })) : []),
        ];
      }, (period, i) => ({ title: periodName(period, true), lines: [{ value: String(counts[i]), name: counts[i] === 1 ? "volunteer" : "volunteers" }] }))),
      asTable: table([daily ? "Day" : "Month", "Volunteers"], periods.map((p, i) => [periodName(p, true), String(counts[i])]), [1]),
    };
  }

  function spread(): Chart {
    const ranges = histogram(input.people.map((p) => (p.minutes ?? 0) / 60));
    const name = (r: { from: number; to: number }) => `${r.from}–${r.to}`;
    return {
      title: "Hours per volunteer", about: "How many volunteers gave this many hours in total.",
      body: drawing(280, (width) => {
        const [top, bottom, height] = [24, 208, 236];
        const slot = width / ranges.length;
        const most = Math.max(...ranges.map((r) => r.count));
        const bar = Math.min(24, slot * 0.7);
        return canvas(width, height,
          svg("line", { x1: 0, x2: width, y1: bottom, y2: bottom, stroke: BASELINE }),
          ...ranges.map((r, i) => {
            const center = (i + 0.5) * slot;
            const y = bottom - (r.count / most) * (bottom - top);
            return describe(svg("g", { class: "hover:opacity-75" },
              svg("rect", { x: i * slot, y: 0, width: slot, height: bottom, fill: "transparent" }),
              ...(r.count ? [column(center - bar / 2, y, bar, bottom, BRAND)] : []),
              label(String(r.count), center, y - 10, { "text-anchor": "middle", fill: INK, "font-weight": 600 }),
              label(`${name(r)}${i ? "" : " h"}`, center, bottom + 16, { "text-anchor": "middle" })),
              { title: `${r.from} to under ${r.to} hours`, lines: [{ value: String(r.count), name: r.count === 1 ? "volunteer" : "volunteers" }] }, true);
          }));
      }),
      asTable: table(["Hours", "Volunteers"], ranges.map((r) => [`${r.from} to under ${r.to}`, String(r.count)]), [1]),
    };
  }

  function mostHours(): Chart {
    const top = [...input.people].sort((a, b) => (b.minutes ?? 0) - (a.minutes ?? 0)).slice(0, TOP);
    const most = top[0].minutes || 1;
    const parts = sumBy(rows, (r) => JSON.stringify([r.person_id, r.team_id]));
    const teamsOf = (person: Person) => teamOrder.map((team) => ({ team, minutes: parts.get(JSON.stringify([person.id, team.id])) ?? 0 })).filter((part) => part.minutes);
    return {
      title: "Most hours", about: `${top.length < input.people.length ? `The top ${top.length} of ${people(input.people.length)}` : people(top.length)}, split by team and colored by organization. Click a name to see the entries.`, wide: true, legend: legend(),
      body: el("div", "grid grid-cols-[minmax(0,10rem)_1fr] items-center gap-x-3 gap-y-2 text-sm", ...top.flatMap((person) => {
        const bar = el("div", "flex h-4 gap-0.5 overflow-hidden rounded-r");
        bar.style.width = `${((person.minutes ?? 0) / most) * 100}%`;
        bar.append(...teamsOf(person).map(({ team, minutes }) => {
          const part = el("div", "h-full hover:opacity-75");
          part.style.flex = `${minutes} 0 0`;
          part.style.background = colorOf(team.organization);
          return describe(part, { title: person.name, lines: [{ value: short(minutes), name: team.name ? `${team.organization} / ${team.name}` : NO_TEAM, color: colorOf(team.organization) }] });
        }));
        const name = button(person.name, `${LINK} truncate`, () => input.openPerson(person));
        name.title = person.name;
        const value = el("span", "absolute top-1/2 -translate-y-1/2 whitespace-nowrap pl-2 tabular-nums text-gray-700", short(person.minutes ?? 0));
        value.style.left = bar.style.width;
        return [name, el("div", "pr-16", el("div", "relative", bar, value))]; // room for the number after the longest bar
      })),
      asTable: table(["Name", "Teams", "Hours"], top.map((p) => [p.name, teamsOf(p).map(({ team, minutes }) => `${team.name ?? NO_TEAM} (${short(minutes)})`).join(", "), hours(p.minutes)]), [2]),
    };
  }

  return el("div", "grid gap-x-8 gap-y-10 p-4 sm:p-6 lg:grid-cols-2", ...[overTime(), flow(), teamCalendar(), activeVolunteers(), spread(), mostHours()].map(section));
}
