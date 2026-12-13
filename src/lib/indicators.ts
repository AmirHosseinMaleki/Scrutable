/** The numbers on past election cards. No Astro imports so they can be unit tested. */
import { INDICATOR_IDS, type IndicatorId, type Indicators } from '../content/schemas';
import type { DatedElection } from './story';

const LABELS: Record<IndicatorId, string> = {
  unemployment: 'Unemployment',
  inflation: 'Inflation',
  public_debt: 'Public debt, as a share of GDP',
  growth: 'Economic growth',
};

/** A level is compared before and after the term; a yearly rate is averaged over it. */
const MODE: Record<IndicatorId, 'change' | 'average'> = {
  unemployment: 'change',
  inflation: 'average',
  public_debt: 'change',
  growth: 'average',
};

export interface TermYears {
  /** First and last calendar year that count for this winner: a year belongs to whoever held office for most of it. */
  first: number;
  last: number;
}

type Shown = Extract<Indicators, { shown: true }>;
export type Series = Shown['series'][number];

/**
 * The counted years of the term that followed `election`. It ends where the next election of the same kind starts,
 * so undefined when that election has no date yet.
 */
export function termYears(
  election: DatedElection,
  all: { kind: string; date?: string }[],
  takesOffice: Shown['takes_office']['year'],
): TermYears | undefined {
  const offset = takesOffice === 'following_year' ? 1 : 0;
  const next = all
    .filter((e) => e.kind === election.kind && e.date !== undefined && e.date > election.date)
    .map((e) => e.date!)
    .sort()[0];
  if (!next) return undefined;
  return { first: Number(election.date.slice(0, 4)) + offset, last: Number(next.slice(0, 4)) + offset - 1 };
}

export interface IndicatorRow {
  id: IndicatorId;
  label: string;
  /** The figure in words, or what is missing. */
  text: string;
  missing: boolean;
  measure?: string;
  source?: Pick<Extract<Series, { status: 'found' }>, 'source_url' | 'source_date' | 'last_checked' | 'source_date_is_retrieval'>;
  checked_on?: string;
}

const pct = (n: number) => `${n.toFixed(1)}%`;

function describe(mode: 'change' | 'average', values: Record<string, number>, { first, last }: TermYears, ongoing: boolean): string | undefined {
  const at = (y: number) => values[String(y)];
  // A running term stops at the latest year published; a finished one needs every year.
  let end = last;
  if (ongoing) while (end >= first && at(end) === undefined) end -= 1;
  if (end < first) return undefined;

  if (mode === 'change') {
    const before = at(first - 1);
    const after = at(end);
    return before === undefined || after === undefined ? undefined : `${pct(before)} in ${first - 1}, ${pct(after)} in ${end}.`;
  }
  const years = Array.from({ length: end - first + 1 }, (_, i) => at(first + i));
  if (years.some((v) => v === undefined)) return undefined;
  const average = (years as number[]).reduce((sum, v) => sum + v, 0) / years.length;
  return years.length === 1 ? `${pct(average)} in ${first}.` : `${pct(average)} a year on average, ${first} to ${end}.`;
}

/** Always four rows in the same order, so no term is shown with fewer numbers than another. */
export function indicatorRows(series: Series[], years: TermYears, ongoing: boolean): IndicatorRow[] {
  return INDICATOR_IDS.map((id) => {
    const s = series.find((x) => x.id === id);
    const row = { id, label: LABELS[id] };
    if (!s || s.status === 'not_found') return { ...row, text: 'Not added', missing: true, checked_on: s?.checked_on };
    const text = describe(MODE[id], s.values, years, ongoing);
    const source = { source_url: s.source_url, source_date: s.source_date, last_checked: s.last_checked, source_date_is_retrieval: s.source_date_is_retrieval };
    const gap = ongoing ? 'No figure for this term is published yet.' : 'The source has no figures for all of these years.';
    return { ...row, text: text ?? gap, missing: text === undefined, measure: s.measure, source };
  });
}
