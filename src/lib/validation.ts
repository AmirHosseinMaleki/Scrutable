import { collections, INDICATOR_IDS, type CollectionName } from '../content/schemas';
import { collectFacts, collectStrings } from './sources';
import { daysBetween, STALE_AFTER_DAYS } from './dates';

export interface Issue {
  level: 'error' | 'warning';
  file: string;
  message: string;
}

export interface Entry {
  /** Path relative to src/content, e.g. "people/candidate-a.yaml". */
  file: string;
  /** Id without extension, e.g. "fr-presidential-2027/candidate-a". */
  id: string;
  data: unknown;
}

export type Loaded = Record<CollectionName, Entry[]>;

/** Wording that CLAUDE.md bans (neutrality rules). Matched as whole words, case-insensitive. */
export const BANNED_WORDS = ['radical', 'bold', 'extreme', 'tough'];

/** Past elections carry exactly this many headline promise slots for the winner. */
export const PROMISES_PER_WINNER = 3;

const SOURCE_FIELDS = ['source_url', 'source_date', 'last_checked'];
const PLACEHOLDER_HOSTS = ['example.com', 'example.org', 'example.net'];
const PLACEHOLDER_NAME = /^(candidate [a-z]|sample\b)/i;

// Parsed data is validated by Zod first; the cross-checks below only run on entries that passed.
type Parsed = { entry: Entry; data: any };

export interface Options {
  /** Does public/people/<file> exist? Skipped when not given (unit tests). */
  photoExists?: (file: string) => boolean;
}

export function validateContent(content: Loaded, today: string, options: Options = {}): Issue[] {
  const issues: Issue[] = [];
  const add = (level: Issue['level'], file: string, message: string) => issues.push({ level, file, message });

  // 1. Schemas -----------------------------------------------------------------------------
  const ok: Record<CollectionName, Parsed[]> = { countries: [], elections: [], people: [], candidacies: [], topics: [], indicators: [] };
  for (const name of Object.keys(collections) as CollectionName[]) {
    for (const entry of content[name]) {
      const result = collections[name].schema.safeParse(entry.data);
      if (result.success) {
        ok[name].push({ entry, data: result.data });
        continue;
      }
      for (const issue of result.error.issues) {
        const path = issue.path.join('.');
        const last = String(issue.path[issue.path.length - 1] ?? '');
        const msg = SOURCE_FIELDS.includes(last)
          ? `${path}: missing or invalid ${last} (every fact needs source_url, source_date and last_checked)`
          : `${path || '(root)'}: ${issue.message}`;
        add('error', entry.file, msg);
      }
    }
  }

  // 2. Sources and freshness on every fact ---------------------------------------------------
  for (const name of Object.keys(collections) as CollectionName[]) {
    for (const { entry, data } of ok[name]) {
      const isSample = Boolean(data.sample);
      // Entries in an election's also_declared list carry their own sample flag.
      const itemSample = (path: string) => {
        const m = path.match(/^also_declared\.(\d+)\./);
        return m ? Boolean(data.also_declared?.[Number(m[1])]?.sample) : false;
      };
      let stalest: { date: string; age: number } | undefined;
      let stale = 0;
      for (const f of collectFacts(data)) {
        const where = f.path || '(root)';
        if (f.source_url !== undefined) {
          const host = new URL(String(f.source_url)).hostname;
          const placeholder = PLACEHOLDER_HOSTS.some((h) => host === h || host.endsWith(`.${h}`));
          if (placeholder && !isSample && !itemSample(f.path)) add('error', entry.file, `${where}: placeholder source (${host}) on content that is not marked sample: true`);
        }
        const sd = typeof f.source_date === 'string' ? f.source_date : undefined;
        const lc = typeof f.last_checked === 'string' ? f.last_checked : undefined;
        const checked = lc ?? (typeof f.checked_on === 'string' ? f.checked_on : undefined);
        if (f.source_date_is_retrieval && sd !== lc) add('error', entry.file, `${where}: source_date_is_retrieval needs source_date equal to last_checked (the day the page was read)`);
        if (sd && sd > today) add('error', entry.file, `${where}: source_date ${sd} is in the future`);
        if (checked && checked > today) add('error', entry.file, `${where}: last_checked ${checked} is in the future`);
        if (sd && lc && lc < sd) add('error', entry.file, `${where}: last_checked ${lc} is before source_date ${sd}`);
        if (checked) {
          const age = daysBetween(checked, today);
          if (age > STALE_AFTER_DAYS) {
            stale += 1;
            if (!stalest || age > stalest.age) stalest = { date: checked, age };
          }
        }
      }
      if (stale > 0 && stalest) {
        add('warning', entry.file, `${stale} fact(s) not checked for more than ${STALE_AFTER_DAYS} days (oldest: ${stalest.date}, ${stalest.age} days ago)`);
      }
    }
  }

  // 3. Wording rules ------------------------------------------------------------------------
  const banned = new RegExp(`\\b(${BANNED_WORDS.join('|')})\\b`, 'i');
  for (const name of Object.keys(collections) as CollectionName[]) {
    for (const { entry, data } of ok[name]) {
      for (const s of collectStrings(data)) {
        // A candidate's own words are quoted as published; everything else is our wording.
        if (s.key === 'quote' || s.key === 'source_url') continue;
        const m = s.value.match(banned);
        if (m) add('error', entry.file, `"${m[0]}" is not allowed in our wording (neutral language only)`);
      }
    }
  }

  // 4. Cross references and neutrality -----------------------------------------------------
  const countries = new Map(ok.countries.map((c) => [c.entry.id, c]));
  const elections = new Map(ok.elections.map((e) => [e.entry.id, e]));
  const people = new Map(ok.people.map((p) => [p.entry.id, p]));

  for (const { entry, data } of ok.people) {
    if (!data.sample && PLACEHOLDER_NAME.test(data.name)) add('error', entry.file, `"${data.name}" looks like a placeholder name but is not marked sample: true`);
    if (!data.sample && !data.sort_name) add('error', entry.file, 'sort_name (surname first) is required so lists can be alphabetical by surname');
    if (data.photo) {
      const { file, source_url } = data.photo as { file: string; source_url: string };
      if (options.photoExists && !options.photoExists(file)) add('error', entry.file, `photo.file "${file}" is not in public/people/`);
      if (!data.sample) {
        if (new URL(source_url).hostname !== 'commons.wikimedia.org') add('error', entry.file, 'photo.source_url must be the file page on commons.wikimedia.org');
        if (file.endsWith('.svg')) add('error', entry.file, 'photo.file must be a photograph (jpg, webp or png), not an svg');
      }
    }
  }

  for (const { entry, data } of ok.topics) {
    if (!countries.has(data.country)) add('error', entry.file, `country "${data.country}" does not exist`);
    if (!entry.id.startsWith(`${data.country}/`)) add('error', entry.file, `topics must live in topics/${data.country}/`);
  }

  const currentYear = Number(today.slice(0, 4));
  for (const { entry, data } of ok.indicators) {
    if (!countries.has(entry.id)) add('error', entry.file, `indicators file must be named after a country; "${entry.id}" does not exist`);
    if (!data.shown) continue;
    const series = data.series as { id: string; status: string; values?: Record<string, number> }[];
    for (const id of INDICATOR_IDS) {
      const n = series.filter((s) => s.id === id).length;
      if (n !== 1) add('error', entry.file, `series "${id}" appears ${n} times; every country needs exactly one (use status: not_found for a gap)`);
    }
    for (const s of series) {
      for (const year of Object.keys(s.values ?? {})) {
        if (Number(year) >= currentYear) add('error', entry.file, `series "${s.id}": ${year} is not a finished year`);
      }
    }
  }

  const upcomingPerCountry = new Map<string, number>();
  for (const { entry, data } of ok.elections) {
    if (!countries.has(data.country)) add('error', entry.file, `country "${data.country}" does not exist`);
    if (data.status !== 'upcoming' && data.also_declared.length > 0) add('error', entry.file, 'also_declared belongs to an upcoming election only');
    const seenSort = new Set<string>();
    for (const a of data.also_declared as { name: string; sort_name: string; sources: { outlet: string; source_url: string }[] }[]) {
      if (seenSort.has(a.sort_name.toLowerCase())) add('error', entry.file, `also_declared: "${a.name}" appears twice`);
      seenSort.add(a.sort_name.toLowerCase());
      const outlets = new Set(a.sources.map((s) => s.outlet.toLowerCase()));
      const hosts = new Set(a.sources.map((s) => new URL(s.source_url).hostname.replace(/^www\./, '')));
      if (outlets.size < 2 || hosts.size < 2) add('error', entry.file, `also_declared: "${a.name}" needs two different outlets (different sites)`);
    }
    if (data.status === 'upcoming') upcomingPerCountry.set(data.country, (upcomingPerCountry.get(data.country) ?? 0) + 1);

    for (const r of data.rounds as { round: number; turnout?: number; results: { name: string; person?: string; share?: number; electoral_votes?: number }[] }[]) {
      if (data.kind === 'presidential' && r.turnout === undefined) add('error', entry.file, `round ${r.round}: turnout is required for presidential elections`);
      if (data.kind === 'presidential' && r.results.some((x) => x.share === undefined)) add('error', entry.file, `round ${r.round}: every result line of a presidential election needs a share`);
      const total = r.results.reduce((sum, x) => sum + (x.share ?? 0), 0);
      // Each share is rounded to 2 decimals, so allow half a hundredth per line.
      if (total > 100 + 0.005 * r.results.length) add('error', entry.file, `round ${r.round}: shares add up to ${total.toFixed(2)}% (more than 100%)`);
      for (const x of r.results) {
        if (x.person && !people.has(x.person)) add('error', entry.file, `round ${r.round}: person "${x.person}" does not exist`);
      }
    }
    if (data.winner) {
      if (data.winner.person && !people.has(data.winner.person)) add('error', entry.file, `winner.person "${data.winner.person}" does not exist`);
      if (data.status === 'past' && data.kind === 'presidential' && !data.winner.person) add('error', entry.file, 'winner.person is required so the 3 headline promises can be attached to a candidacy');
      const last = data.rounds.at(-1);
      // The winner leads the final round: by electoral votes when the lines carry them (US presidential), otherwise by share.
      const byElectoralVotes = last?.results.some((l: { electoral_votes?: number }) => l.electoral_votes !== undefined);
      const key = (l: { share?: number; electoral_votes?: number }) => (byElectoralVotes ? (l.electoral_votes ?? 0) : (l.share ?? 0));
      const top = last ? [...last.results].sort((a: { share?: number; electoral_votes?: number }, b: { share?: number; electoral_votes?: number }) => key(b) - key(a))[0] : undefined;
      if (data.kind === 'presidential' && top && top.name !== data.winner.name) add('error', entry.file, `winner "${data.winner.name}" is not first in the final round (first: "${top.name}")`);
    }
  }
  for (const [country, n] of upcomingPerCountry) {
    if (n > 1) add('error', `countries/${country}.yaml`, `${n} upcoming elections found; the site expects one`);
  }

  const topicsByCountry = new Map<string, string[]>();
  for (const { entry, data } of ok.topics) {
    const slug = entry.id.split('/').pop() as string;
    topicsByCountry.set(data.country, [...(topicsByCountry.get(data.country) ?? []), slug]);
  }

  const seen = new Set<string>();
  for (const { entry, data } of ok.candidacies) {
    const expectedId = `${data.election}/${data.person}`;
    if (entry.id !== expectedId) add('error', entry.file, `file must be candidacies/${expectedId}.yaml (election and person fields decide the path)`);
    if (seen.has(expectedId)) add('error', entry.file, 'duplicate candidacy');
    seen.add(expectedId);

    const election = elections.get(data.election);
    const person = people.get(data.person);
    if (!election) add('error', entry.file, `election "${data.election}" does not exist`);
    if (!person) add('error', entry.file, `person "${data.person}" does not exist`);
    if (person && Boolean(person.data.sample) !== Boolean(data.sample)) add('error', entry.file, `sample flag differs from people/${data.person}.yaml`);
    if (!election) continue;

    const slugs = topicsByCountry.get(election.data.country) ?? [];
    const positionTopics = (data.positions as { topic: string }[]).map((p) => p.topic);

    if (election.data.status === 'upcoming') {
      if (!data.sample && !data.declaration) add('error', entry.file, 'real candidates need a declaration (their own words on their own page, plus one news source)');
      if (data.declaration?.date && data.declaration.date > today) add('error', entry.file, `declaration.date ${data.declaration.date} is in the future`);
      if (data.declaration && data.declaration.news.outlet && new URL(data.declaration.news.source_url).hostname === new URL(data.declaration.own.source_url).hostname) {
        add('error', entry.file, 'declaration: the news source must be a different site from the candidate\'s own page');
      }
      if (!data.sample) {
        for (const p of data.positions as { topic: string; status: string; quote?: string }[]) {
          if (p.status === 'found' && !p.quote) add('error', entry.file, `position "${p.topic}": real positions need the candidate's own words as a quote`);
        }
      }
      if (!data.profile) add('error', entry.file, 'candidates in an upcoming election need a profile (party, family, one_line, background, source)');
      // Same template for everyone: exactly one position (or explicit gap) per topic.
      for (const t of positionTopics) if (!slugs.includes(t)) add('error', entry.file, `position topic "${t}" does not exist for ${election.data.country}`);
      for (const t of slugs) {
        const n = positionTopics.filter((x) => x === t).length;
        if (n !== 1) add('error', entry.file, `topic "${t}" has ${n} positions; every candidate needs exactly one (use status: not_found for a gap)`);
      }
      if (data.promises.length > 0) add('error', entry.file, 'promises belong to past winners only');
    } else {
      if (data.positions.length > 0) add('error', entry.file, 'past candidacies hold promises, not positions');
      if (data.profile) add('error', entry.file, 'past candidacies hold promises only; leave out the profile');
      const isWinner = election.data.winner?.person === data.person;
      if (!isWinner) add('error', entry.file, 'only the winner of a past election has a candidacy file (with promises)');
      if (isWinner && data.promises.length !== PROMISES_PER_WINNER) {
        add('error', entry.file, `winners have exactly ${PROMISES_PER_WINNER} promise slots (use status: not_found for a gap); found ${data.promises.length}`);
      }
      const kinds = new Set((data.promises as { status: string }[]).map((p) => p.status));
      // One rule per term: a tracker's verdicts, or the winner's own pledges, never a mix of the two.
      if (kinds.has('found') && kinds.has('pledge')) add('error', entry.file, 'promises: do not mix rated promises and unrated pledges');
      if (kinds.has('found') && (election.data.term?.ongoing || election.data.term_ongoing)) {
        add('error', entry.file, 'promises: a running term is not rated (use status: pledge or not_found)');
      }
    }
  }

  for (const { entry, data } of ok.elections) {
    const covered = new Set(
      ok.candidacies.filter((c) => c.data.election === entry.id).map((c) => (people.get(c.data.person)?.data.name as string | undefined)?.toLowerCase()),
    );
    for (const a of data.also_declared as { name: string }[]) {
      if (covered.has(a.name.toLowerCase())) add('error', entry.file, `also_declared: "${a.name}" already has a candidate page`);
    }
  }

  // Every declared/official/withdrawn candidacy of an upcoming election needs a candidacy file for each winner too.
  for (const { entry, data } of ok.elections) {
    if (data.status === 'past' && data.winner?.person && !seen.has(`${entry.id}/${data.winner.person}`)) {
      add('error', entry.file, `winner "${data.winner.person}" has no candidacy file with promises`);
    }
  }

  return issues;
}
