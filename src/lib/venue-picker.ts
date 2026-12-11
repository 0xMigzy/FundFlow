// Scan's venue selection: the supported hedge venue cards and the comparison
// venue picker (every other tracked venue, in DEX and CEX groups). Pure, so the
// components and the tests share every rule. Selections are lists of selected
// venue ids, as VenueSelection keeps them (src/lib/scan-routes.ts).
import type { ExchangeKind } from "@/lib/scan-routes";

export const GROUPS: readonly ExchangeKind[] = ["dex", "cex"];

export const GROUP_LABEL: Record<ExchangeKind, string> = { dex: "DEXs", cex: "CEXs" };

export type PickerVenue = { id: string; name: string; kind: ExchangeKind };

/** A group checkbox: every venue in it selected, none, or some (aria-checked="mixed"). */
export type GroupState = "all" | "none" | "some";

/** The comparison venues: every tracked venue that isn't one of the four supported. */
export function comparisonVenues<T extends { supported: boolean }>(venues: readonly T[]): T[] {
  return venues.filter((v) => !v.supported);
}

/** Selected venues in a group, or among all `venues` when `kind` is omitted. Ids not in `venues` don't count. */
export function countSelected(venues: readonly PickerVenue[], selected: readonly string[], kind?: ExchangeKind): { selected: number; total: number } {
  const list = kind ? venues.filter((v) => v.kind === kind) : venues;
  const on = new Set(selected);
  return { selected: list.filter((v) => on.has(v.id)).length, total: list.length };
}

/** The checkbox for a group, or for all `venues` when `kind` is omitted. An empty list is "none". */
export function groupState(venues: readonly PickerVenue[], selected: readonly string[], kind?: ExchangeKind): GroupState {
  const c = countSelected(venues, selected, kind);
  return c.selected === 0 ? "none" : c.selected === c.total ? "all" : "some";
}

/**
 * `selected` with `ids` turned on or off. Selected ids outside `venues` are
 * kept (a venue missing from one refresh stays selected for the next); the
 * result lists `venues`' ids in their order, then those kept ids.
 */
function setMany(venues: readonly PickerVenue[], selected: readonly string[], ids: readonly string[], on: boolean): string[] {
  const next = new Set(selected);
  for (const id of ids) {
    if (on) next.add(id);
    else next.delete(id);
  }
  const known = new Set(venues.map((v) => v.id));
  return [...venues.filter((v) => next.has(v.id)).map((v) => v.id), ...[...next].filter((id) => !known.has(id))];
}

/** Selects or deselects one venue. */
export function toggleVenue(venues: readonly PickerVenue[], selected: readonly string[], id: string): string[] {
  return setMany(venues, selected, [id], !selected.includes(id));
}

/** A group checkbox (all `venues` when `kind` is omitted): a fully selected group is deselected; a partial or empty one is selected. */
export function toggleGroup(venues: readonly PickerVenue[], selected: readonly string[], kind?: ExchangeKind): string[] {
  const ids = venues.filter((v) => !kind || v.kind === kind).map((v) => v.id);
  return setMany(venues, selected, ids, groupState(venues, selected, kind) !== "all");
}

/** Every venue in `venues` selected. */
export function selectAll(venues: readonly PickerVenue[], selected: readonly string[]): string[] {
  return setMany(venues, selected, venues.map((v) => v.id), true);
}

/** No venue in `venues` selected. */
export function deselectAll(venues: readonly PickerVenue[], selected: readonly string[]): string[] {
  return setMany(venues, selected, venues.map((v) => v.id), false);
}

/** Venues whose name or id matches the search, ignoring case, spaces and punctuation. */
export function matchVenues<T extends PickerVenue>(venues: readonly T[], query: string): T[] {
  const q = fold(query);
  return q ? venues.filter((v) => fold(v.name).includes(q) || fold(v.id).includes(q)) : [...venues];
}

const fold = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
