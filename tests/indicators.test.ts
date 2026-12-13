import { describe, expect, it } from 'vitest';
import { indicatorRows, termYears, type Series } from '../src/lib/indicators';

const src = { source_url: 'https://example.com/s', source_date: '2026-10-01', last_checked: '2026-11-01' };
const values = { '2008': 5, '2009': 9, '2010': 10, '2011': 8, '2012': 7 };
const series = (id: Series['id']): Series => ({ id, status: 'found', measure: 'Sample.', values, ...src });
const all = (['unemployment', 'inflation', 'public_debt', 'growth'] as const).map(series);
const election = (date: string) => ({ kind: 'presidential', date }) as any;
const elections = [election('2008-11-04'), election('2012-11-06'), { kind: 'senate', date: '2010-11-02' }, { kind: 'presidential' }];

describe('termYears', () => {
  it('starts the year after the election when the winner takes office in January', () => {
    expect(termYears(elections[0], elections, 'following_year')).toEqual({ first: 2009, last: 2012 });
  });

  it('counts the election year when the winner takes office early in it', () => {
    expect(termYears(election('2012-04-22'), [election('2017-04-23')], 'election_year')).toEqual({ first: 2012, last: 2016 });
  });

  it('gives nothing while the next election has no date', () => {
    expect(termYears(elections[1], elections, 'following_year')).toBeUndefined();
  });
});

describe('indicatorRows', () => {
  const years = { first: 2009, last: 2012 };

  it('compares levels with the year before the term and averages rates over it', () => {
    const rows = indicatorRows(all, years, false);
    expect(rows.map((r) => r.id)).toEqual(['unemployment', 'inflation', 'public_debt', 'growth']);
    expect(rows[0]!.text).toBe('5.0% in 2008, 7.0% in 2012.');
    expect(rows[1]!.text).toBe('8.5% a year on average, 2009 to 2012.');
  });

  it('stops a running term at the latest year published', () => {
    const rows = indicatorRows(all, { first: 2011, last: 2014 }, true);
    expect(rows[0]!.text).toBe('10.0% in 2010, 7.0% in 2012.');
    expect(rows[3]!.text).toBe('7.5% a year on average, 2011 to 2012.');
    expect(indicatorRows(all, { first: 2013, last: 2016 }, true)[0]).toMatchObject({ missing: true, text: 'No figure for this term is published yet.' });
  });

  it('says so when a finished term lacks a year, and keeps all four rows', () => {
    const rows = indicatorRows([series('unemployment')], { first: 2008, last: 2012 }, false);
    expect(rows).toHaveLength(4);
    expect(rows[0]).toMatchObject({ missing: true, text: 'The source has no figures for all of these years.' });
    expect(rows[1]).toMatchObject({ missing: true, text: 'Not added' });
  });
});
