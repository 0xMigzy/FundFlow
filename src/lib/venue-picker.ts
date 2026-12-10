// Perp + perp venue picker: which venues are ticked, per section. Pure, so
// the browser component and the tests share every rule.

export type VenueSection = "solana" | "cex" | "dex";

export const SECTIONS: readonly VenueSection[] = ["solana", "cex", "dex"];

export const SECTION_LABEL: Record<VenueSection, string> = { solana: "Solana", cex: "CEX", dex: "Perp DEX" };

/** Why Solana's last venue stays ticked (shown as a tooltip). */
export const SOLANA_REQUIRED_REASON = "Every pair needs a Solana leg, so at least one Solana venue stays on.";

export type PickerVenue = { id: string; name: string; section: VenueSection };

/** The section checkbox: every venue ticked, none, or some (aria-checked="mixed"). */
export type SectionState = "all" | "none" | "mixed";

export function sectionState(venues: readonly PickerVenue[], section: VenueSection, off: ReadonlySet<string>): SectionState {
  const inSection = venues.filter((v) => v.section === section);
  const on = inSection.filter((v) => !off.has(v.id)).length;
  return on === inSection.length ? "all" : on === 0 ? "none" : "mixed";
}

/** Ticked venues in a section, or overall when `section` is omitted. */
export function countOn(venues: readonly PickerVenue[], off: ReadonlySet<string>, section?: VenueSection): { on: number; total: number } {
  const list = section ? venues.filter((v) => v.section === section) : venues;
  return { on: list.filter((v) => !off.has(v.id)).length, total: list.length };
}

/** False for the last ticked Solana venue: unticking it would leave no pair with a Solana leg. */
export function canTurnOff(venues: readonly PickerVenue[], id: string, off: ReadonlySet<string>): boolean {
  const venue = venues.find((v) => v.id === id);
  if (!venue || off.has(id)) return false;
  if (venue.section !== "solana") return true;
  return countOn(venues, off, "solana").on > 1;
}

/** Ticks or unticks one venue; unticking the last Solana venue does nothing. Returns the new set of unticked venues. */
export function toggleVenue(venues: readonly PickerVenue[], id: string, off: ReadonlySet<string>): Set<string> {
  const next = new Set(off);
  if (off.has(id)) next.delete(id);
  else if (canTurnOff(venues, id, off)) next.add(id);
  return next;
}

/** Whether the section checkbox can untick its whole section (never Solana's). */
export function canClearSection(section: VenueSection): boolean {
  return section !== "solana";
}

/**
 * The section checkbox: a fully ticked section is unticked in one click
 * (except Solana's, which must keep a venue on); a mixed or empty one is ticked.
 */
export function toggleSection(venues: readonly PickerVenue[], section: VenueSection, off: ReadonlySet<string>): Set<string> {
  const ids = venues.filter((v) => v.section === section).map((v) => v.id);
  const next = new Set(off);
  if (sectionState(venues, section, off) === "all") {
    if (!canClearSection(section)) return next;
    for (const id of ids) next.add(id);
  } else {
    for (const id of ids) next.delete(id);
  }
  return next;
}

/** Venues whose name matches the search, ignoring case, spaces and punctuation. */
export function matchVenues<T extends PickerVenue>(venues: readonly T[], query: string): T[] {
  const q = fold(query);
  return q ? venues.filter((v) => fold(v.name).includes(q) || fold(v.id).includes(q)) : [...venues];
}

const fold = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

export type PickerMemory = { off: string[]; collapsed: VenueSection[] };

/**
 * What the picker saved in localStorage, kept only where it still applies:
 * known venues, known sections, and never every Solana venue off. Anything
 * unreadable is the default: every venue on, every section open.
 */
export function readPickerMemory(raw: string | null, venues: readonly PickerVenue[]): PickerMemory {
  const fresh: PickerMemory = { off: [], collapsed: [] };
  if (!raw) return fresh;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return fresh;
  }
  if (typeof parsed !== "object" || parsed === null) return fresh;
  const known = new Set(venues.map((v) => v.id));
  const off = "off" in parsed && Array.isArray(parsed.off) ? parsed.off.filter((id): id is string => typeof id === "string" && known.has(id)) : [];
  const collapsed =
    "collapsed" in parsed && Array.isArray(parsed.collapsed)
      ? parsed.collapsed.filter((s): s is VenueSection => SECTIONS.includes(s as VenueSection))
      : [];
  const offSet = new Set(off);
  const solanaOn = venues.some((v) => v.section === "solana" && !offSet.has(v.id));
  return { off: solanaOn ? off : off.filter((id) => venues.find((v) => v.id === id)?.section !== "solana"), collapsed };
}
