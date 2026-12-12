// Radar-2 scoring engine, snapshot parser, farm playbook generator, and board gate validator.
// Pure TypeScript compatible with Node 22 native type stripping (no runtime dependencies).

export interface ProtocolEntry {
  readonly slug: string;
  readonly name: string;
  readonly category: string | null;
  readonly chains: readonly string[];
  readonly tvl_usd: number;
  readonly change_7d: number | null;
  readonly mcap_usd: number | null;
  readonly listed_at: string | null;
  readonly gecko_id: string | null;
  readonly symbol: string | null;
}

export interface MarketSnapshot {
  readonly as_of: string;
  readonly source: string;
  readonly floor_usd: number;
  readonly protocols: readonly ProtocolEntry[];
  readonly watchlist: readonly string[];
}

export interface ModelBreakdown {
  readonly category_multiple: number;
  readonly growth_pct: number;
  readonly growth_multiplier: number;
  readonly maturity_multiplier: number;
  readonly size_factor: number;
  readonly breadth_multiplier: number;
  readonly age_days: number | null;
}

export interface RankedProtocolRow {
  readonly rank: number;
  readonly slug: string;
  readonly name: string;
  readonly category: string | null;
  readonly chains: readonly string[];
  readonly tvl_usd: number;
  readonly change_7d: number | null;
  readonly mcap_usd: number | null;
  readonly listed_at: string | null;
  readonly gecko_id: string | null;
  readonly symbol: string | null;
  readonly token_status: 'pre-token';
  readonly age_days: number | null;
  readonly implied_value_usd: number;
  readonly model: ModelBreakdown;
  readonly farm_steps: readonly string[];
}

export interface DashboardProtocolRow {
  readonly rank: number;
  readonly slug: string;
  readonly name: string;
  readonly category: string | null;
  readonly chains: readonly string[];
  readonly tvl_usd: number;
  readonly change_7d: number | null;
  readonly age_days: number | null;
  readonly implied_value_usd: number;
  readonly category_multiple: number;
  readonly size_factor: number;
  readonly growth_multiplier: number;
  readonly maturity_multiplier: number;
  readonly breadth_multiplier: number;
}

export interface LiveTokenEntry {
  readonly slug: string;
  readonly name: string;
  readonly category: string | null;
  readonly chains: readonly string[];
  readonly tvl_usd: number;
  readonly change_7d: number | null;
  readonly mcap_usd: number;
  readonly symbol: string | null;
  readonly gecko_id: string | null;
}

export interface ModelConfigSpec {
  readonly size_knee_usd: number;
  readonly size_exponent: number;
  readonly size_floor: number;
  readonly growth_floor: number;
  readonly growth_cap: number;
  readonly growth_weight: number;
  readonly maturity_peak_days: number;
  readonly maturity_floor: number;
  readonly unknown_age_multiplier: number;
  readonly breadth_per_chain: number;
  readonly breadth_cap: number;
}

export interface RadarPayload {
  readonly as_of: string;
  readonly source: string;
  readonly model_version: string;
  readonly floor_usd: number;
  readonly watchlist_size: number;
  readonly watchlist_slugs: readonly string[];
  readonly board_size: number;
  readonly early_size: number;
  readonly live_size: number;
  readonly global_multiple: number;
  readonly model: ModelConfigSpec;
  readonly rows: readonly DashboardProtocolRow[];
  readonly live: readonly LiveTokenEntry[];
}

export interface RadarOutput {
  readonly board: readonly RankedProtocolRow[];
  readonly radar: RadarPayload;
}

const RADAR_PARAMETERS: ModelConfigSpec = {
  size_knee_usd: 250_000_000,
  size_exponent: 0.25,
  size_floor: 0.45,
  growth_floor: -60,
  growth_cap: 120,
  growth_weight: 0.6,
  maturity_peak_days: 900,
  maturity_floor: 0.7,
  unknown_age_multiplier: 0.85,
  breadth_per_chain: 0.03,
  breadth_cap: 1.12,
};

const RATIO_WINSOR_MIN = 0.005;
const RATIO_WINSOR_MAX = 5;
const MULTIPLE_CLAMP_MIN = 0.03;
const MULTIPLE_CLAMP_MAX = 0.65;
const MIN_CATEGORY_SAMPLE_SIZE = 3;
const FIVE_YEARS_IN_DAYS = 1825;
const MATURITY_FIVE_YEAR_LEVEL = 0.9;
const MATURITY_LONG_TERM_FLOOR = 0.82;
const MILLIS_PER_UTC_DAY = 86_400_000;
const LIVE_BENCHMARK_LIMIT = 24;
const STEP_MIN_CHARS = 20;
const STEP_MAX_CHARS = 600;

const DISQUALIFIED_CATEGORIES: ReadonlySet<string> = new Set([
  'Bridge',
  'Canonical Bridge',
  'Liquid Staking',
  'Liquid Restaking',
  'Restaked BTC',
  'CEX',
]);

const VERSION_SUFFIX_PATTERN = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const DERIVATIVE_PRODUCT_WORD_PATTERN = /\b(wrapped|staked|staking)\b/i;
const EXCHANGE_PREFIX_PATTERN = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)\b/i;

function clampToRange(value: number, lower: number, upper: number): number {
  if (value < lower) return lower;
  if (value > upper) return upper;
  return value;
}

function roundFourDecimals(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

function computeMedianValue(samples: readonly number[]): number {
  if (samples.length === 0) return 0;
  const ordered = [...samples].sort((left, right) => left - right);
  const middleIndex = Math.floor(ordered.length / 2);
  if (ordered.length % 2 === 1) {
    return ordered[middleIndex]!;
  }
  return (ordered[middleIndex - 1]! + ordered[middleIndex]!) / 2;
}

function elapsedDaysSinceListing(asOfDate: string, listedDate: string | null): number | null {
  if (listedDate === null) return null;
  const snapshotEpoch = Date.parse(`${asOfDate}T00:00:00Z`);
  const listingEpoch = Date.parse(`${listedDate}T00:00:00Z`);
  if (!Number.isFinite(snapshotEpoch) || !Number.isFinite(listingEpoch)) {
    return null;
  }
  const deltaDays = Math.round((snapshotEpoch - listingEpoch) / MILLIS_PER_UTC_DAY);
  return deltaDays < 0 ? 0 : deltaDays;
}

function isLiveTokenProtocol(entry: ProtocolEntry): boolean {
  return (
    (entry.gecko_id !== null || entry.symbol !== null) &&
    entry.mcap_usd !== null &&
    entry.mcap_usd > 0 &&
    entry.tvl_usd > 0
  );
}

function isEligiblePreTokenCandidate(entry: ProtocolEntry): boolean {
  if (entry.gecko_id !== null || entry.symbol !== null || entry.mcap_usd !== null) {
    return false;
  }
  if (entry.category !== null && DISQUALIFIED_CATEGORIES.has(entry.category)) {
    return false;
  }
  if (VERSION_SUFFIX_PATTERN.test(entry.name)) {
    return false;
  }
  if (DERIVATIVE_PRODUCT_WORD_PATTERN.test(entry.name)) {
    return false;
  }
  if (EXCHANGE_PREFIX_PATTERN.test(entry.name)) {
    return false;
  }
  return true;
}

interface ValuationTable {
  readonly globalMultiple: number;
  readonly byCategory: ReadonlyMap<string, number>;
}

function deriveCategoryValuationMultiples(protocols: readonly ProtocolEntry[]): ValuationTable {
  const allFilteredRatios: number[] = [];
  const groupedByCategory = new Map<string, number[]>();

  for (const item of protocols) {
    if (!isLiveTokenProtocol(item)) continue;
    const ratio = (item.mcap_usd as number) / item.tvl_usd;
    if (ratio < RATIO_WINSOR_MIN || ratio > RATIO_WINSOR_MAX) continue;

    allFilteredRatios.push(ratio);

    if (item.category !== null && item.category.length > 0) {
      const existing = groupedByCategory.get(item.category);
      if (existing === undefined) {
        groupedByCategory.set(item.category, [ratio]);
      } else {
        existing.push(ratio);
      }
    }
  }

  const rawGlobal = allFilteredRatios.length > 0 ? computeMedianValue(allFilteredRatios) : 0.2;
  const clampedGlobal = clampToRange(rawGlobal, MULTIPLE_CLAMP_MIN, MULTIPLE_CLAMP_MAX);
  const globalMultiple = roundFourDecimals(clampedGlobal);

  const byCategory = new Map<string, number>();
  for (const [categoryName, ratios] of groupedByCategory.entries()) {
    if (ratios.length < MIN_CATEGORY_SAMPLE_SIZE) {
      byCategory.set(categoryName, globalMultiple);
      continue;
    }
    const categoryMedian = computeMedianValue(ratios);
    const shrunkEstimate = (categoryMedian + rawGlobal) / 2;
    const boundedMultiple = clampToRange(shrunkEstimate, MULTIPLE_CLAMP_MIN, MULTIPLE_CLAMP_MAX);
    byCategory.set(categoryName, roundFourDecimals(boundedMultiple));
  }

  return { globalMultiple, byCategory };
}

// How much a protocol's sheer size trims its implied value.
// Below the knee the size term is neutral; past it the term decays
// as a quarter-power of the knee-to-TVL ratio, never below the floor.
function sizeDecay(lockedUsd: number): number {
  const knee = RADAR_PARAMETERS.size_knee_usd;
  if (lockedUsd <= knee) {
    return 1;
  }
  const decayed = Math.pow(knee / lockedUsd, RADAR_PARAMETERS.size_exponent);
  return decayed < RADAR_PARAMETERS.size_floor ? RADAR_PARAMETERS.size_floor : decayed;
}

// The weekly-momentum term: the 7-day TVL move, winsorised into its
// band, then scaled into a multiplier centred on 1.
function weeklyBoost(movePct: number | null): {
  readonly boundedPct: number;
  readonly multiplier: number;
} {
  const observed = movePct === null ? 0 : movePct;
  const boundedPct = clampToRange(
    observed,
    RADAR_PARAMETERS.growth_floor,
    RADAR_PARAMETERS.growth_cap,
  );
  const multiplier = 1 + (boundedPct / 100) * RADAR_PARAMETERS.growth_weight;
  return { boundedPct, multiplier };
}

// Seasoning: a protocol with no token scores higher as it survives
// longer without one, peaks near two-and-a-half years, then drifts
// back down as the "still no token" signal goes stale.
function seasoningCurve(daysListed: number | null): number {
  if (daysListed === null) {
    return RADAR_PARAMETERS.unknown_age_multiplier;
  }
  const peakDay = RADAR_PARAMETERS.maturity_peak_days;
  const floorLevel = RADAR_PARAMETERS.maturity_floor;
  if (daysListed <= peakDay) {
    return floorLevel + (1 - floorLevel) * (daysListed / peakDay);
  }
  if (daysListed <= FIVE_YEARS_IN_DAYS) {
    const downSpan = FIVE_YEARS_IN_DAYS - peakDay;
    return 1 - (1 - MATURITY_FIVE_YEAR_LEVEL) * ((daysListed - peakDay) / downSpan);
  }
  const beyondYears = Math.min((daysListed - FIVE_YEARS_IN_DAYS) / FIVE_YEARS_IN_DAYS, 1);
  const drift = MATURITY_FIVE_YEAR_LEVEL - MATURITY_LONG_TERM_FLOOR;
  const eased = MATURITY_FIVE_YEAR_LEVEL - drift * beyondYears;
  return eased < MATURITY_LONG_TERM_FLOOR ? MATURITY_LONG_TERM_FLOOR : eased;
}

// Each chain beyond the first adds a small premium, capped.
function networkSpread(chainList: readonly string[]): number {
  const extra = chainList.length - 1;
  const counted = extra > 0 ? extra : 0;
  const premium = 1 + RADAR_PARAMETERS.breadth_per_chain * counted;
  return premium > RADAR_PARAMETERS.breadth_cap ? RADAR_PARAMETERS.breadth_cap : premium;
}

interface PlaybookActionRule {
  readonly tokens: readonly string[];
  readonly compose: (stakeUsd: number, protocolName: string, primaryChain: string) => string;
}

const CATEGORY_PLAYBOOKS: readonly PlaybookActionRule[] = [
  {
    tokens: ['lend', 'cdp', 'collateral'],
    compose: (stakeUsd, protocolName, primaryChain) =>
      `Supply $${stakeUsd} of USDC to ${protocolName} on ${primaryChain} and keep the position open.`,
  },
  {
    tokens: ['dex', 'yield', 'leveraged farm'],
    compose: (stakeUsd, protocolName, primaryChain) =>
      `Provide $${stakeUsd} of liquidity to ${protocolName}'s main pool on ${primaryChain} and keep the position open.`,
  },
  {
    tokens: ['bridge'],
    compose: (stakeUsd, protocolName, primaryChain) =>
      `Bridge $${stakeUsd} of USDC to ${primaryChain} through ${protocolName} and use the bridged funds in its app.`,
  },
  {
    tokens: ['staking', 'restak'],
    compose: (stakeUsd, protocolName) =>
      `Stake $${stakeUsd} of the chain's staking asset through ${protocolName} and keep the receipt.`,
  },
  {
    tokens: ['perpetual', 'derivative'],
    compose: (stakeUsd, protocolName) =>
      `Deposit $${stakeUsd} of USDC as margin on ${protocolName} and open one small hedge.`,
  },
  {
    tokens: ['prediction'],
    compose: (stakeUsd, protocolName) =>
      `Fund $${stakeUsd} and place one market position on ${protocolName}.`,
  },
  {
    tokens: ['curator', 'allocator'],
    compose: (stakeUsd, protocolName, primaryChain) =>
      `Deposit $${stakeUsd} into a ${protocolName} vault on ${primaryChain} and keep the shares.`,
  },
  {
    tokens: ['stable'],
    compose: (stakeUsd, protocolName, primaryChain) =>
      `Mint or deposit $${stakeUsd} of the stable asset through ${protocolName} on ${primaryChain}.`,
  },
  {
    tokens: ['rwa'],
    compose: (stakeUsd, _protocolName, primaryChain) =>
      `Mint $${stakeUsd} of the protocol's yield asset on ${primaryChain} and hold it.`,
  },
  {
    tokens: ['insurance'],
    compose: (stakeUsd, protocolName, primaryChain) =>
      `Buy $${stakeUsd} of cover from ${protocolName} on ${primaryChain} and keep the policy.`,
  },
  {
    tokens: ['basis'],
    compose: (stakeUsd, protocolName, primaryChain) =>
      `Deposit $${stakeUsd} of USDC into ${protocolName}'s basis vault on ${primaryChain} and hold the position.`,
  },
  {
    tokens: ['launchpad'],
    compose: (stakeUsd, protocolName) =>
      `Stake $${stakeUsd} on ${protocolName} to join its next launch and complete the launch tasks.`,
  },
];

function selectStakeTierUsd(tvlUsd: number): number {
  if (tvlUsd >= 1_000_000_000) return 250;
  if (tvlUsd >= 250_000_000) return 150;
  if (tvlUsd >= 50_000_000) return 100;
  return 50;
}

function selectHoldDurationDays(ageDays: number | null): number {
  if (ageDays === null) return 45;
  if (ageDays < 180) return 60;
  if (ageDays < 365) return 45;
  return 30;
}

function resolvePrimaryActionLine(
  entry: ProtocolEntry,
  stakeUsd: number,
  primaryChain: string,
): string {
  const normalizedCategory = (entry.category ?? '').toLowerCase();
  for (const rule of CATEGORY_PLAYBOOKS) {
    if (rule.tokens.some((token) => normalizedCategory.includes(token))) {
      return rule.compose(stakeUsd, entry.name, primaryChain);
    }
  }
  return `Deposit $${stakeUsd} of USDC into ${entry.name} on ${primaryChain} and keep the position open.`;
}

function formatPlaybookStep(instruction: string, costNote: string, timeNote: string): string {
  let rendered = `${instruction} Cost: ${costNote}. Time: ${timeNote}.`;
  if (rendered.length > STEP_MAX_CHARS) {
    rendered = `${rendered.slice(0, STEP_MAX_CHARS - 4)}...`;
  }
  if (rendered.length < STEP_MIN_CHARS) {
    rendered = `${rendered} Hold the position and check the protocol's own page.`;
  }
  return rendered;
}

function composeFarmPlaybook(entry: ProtocolEntry, ageDays: number | null): readonly string[] {
  const primaryChain = entry.chains.length > 0 ? entry.chains[0]! : 'its main chain';
  const secondaryChain = entry.chains.length > 1 ? entry.chains[1]! : null;
  const stakeUsd = selectStakeTierUsd(entry.tvl_usd);
  const setupGasUsd = stakeUsd >= 150 ? 8 : 4;
  const holdDays = selectHoldDurationDays(ageDays);

  const followUpStep =
    secondaryChain === null
      ? formatPlaybookStep(
          'Make one qualifying action each week, such as a deposit, a borrow, a swap or a vote.',
          'about $2 of gas a week',
          '10 minutes a week',
        )
      : formatPlaybookStep(
          `Repeat the same position on ${secondaryChain} as well, so the activity is counted on two chains.`,
          `about $${stakeUsd} more capital and $4 of gas`,
          '15 minutes to set up',
        );

  return [
    formatPlaybookStep(
      'Use a fresh wallet that holds only the funds you plan to farm, and keep its seed phrase offline.',
      'under $3 of gas for the first transaction',
      '5 minutes',
    ),
    formatPlaybookStep(
      resolvePrimaryActionLine(entry, stakeUsd, primaryChain),
      `$${stakeUsd} of capital and about $${setupGasUsd} of gas`,
      '15 minutes to set up',
    ),
    followUpStep,
    formatPlaybookStep(
      `Hold the position for at least ${holdDays} days so the activity is counted in more than one snapshot.`,
      `the $${stakeUsd} stays in the position`,
      `${holdDays} days`,
    ),
    formatPlaybookStep(
      "Once a month, check the protocol's own points or rewards page and record your points balance in a farm log.",
      'no fee to check',
      '10 minutes a month',
    ),
    formatPlaybookStep(
      'Never pay to claim and never connect your wallet from a link in a direct message: claim only from the link the protocol itself publishes.',
      'nothing; a paid claim is a scam',
      '2 minutes to verify the link',
    ),
    formatPlaybookStep(
      'When a token launches, claim it, sell half at once, and decide on the rest only after a week of trading.',
      'about $5 of gas to claim and sell',
      '20 minutes on launch day',
    ),
  ];
}

function selectTopLiveBenchmarks(protocols: readonly ProtocolEntry[]): readonly LiveTokenEntry[] {
  const liveEntries: LiveTokenEntry[] = [];
  for (const item of protocols) {
    if (!isLiveTokenProtocol(item)) continue;
    liveEntries.push({
      slug: item.slug,
      name: item.name,
      category: item.category,
      chains: [...item.chains],
      tvl_usd: item.tvl_usd,
      change_7d: item.change_7d,
      mcap_usd: item.mcap_usd as number,
      symbol: item.symbol,
      gecko_id: item.gecko_id,
    });
  }

  liveEntries.sort((left, right) => {
    if (right.mcap_usd !== left.mcap_usd) {
      return right.mcap_usd - left.mcap_usd;
    }
    return left.slug < right.slug ? -1 : left.slug > right.slug ? 1 : 0;
  });

  return liveEntries.slice(0, LIVE_BENCHMARK_LIMIT);
}

function assertObjectRecord(candidate: unknown, label: string): Record<string, unknown> {
  if (candidate === null || typeof candidate !== 'object' || Array.isArray(candidate)) {
    throw new Error(`snapshot validation failed: ${label} must be an object`);
  }
  return candidate as Record<string, unknown>;
}

function readRequiredString(record: Record<string, unknown>, field: string, label: string): string {
  const value = record[field];
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`snapshot validation failed: ${label}.${field} must be a non-empty string`);
  }
  return value;
}

function readNullableString(
  record: Record<string, unknown>,
  field: string,
  label: string,
): string | null {
  const value = record[field];
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') {
    throw new Error(`snapshot validation failed: ${label}.${field} must be a string or null`);
  }
  return value;
}

function readFiniteNumber(record: Record<string, unknown>, field: string, label: string): number {
  const value = record[field];
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`snapshot validation failed: ${label}.${field} must be a finite number`);
  }
  return value;
}

function readNullableNumber(
  record: Record<string, unknown>,
  field: string,
  label: string,
): number | null {
  const value = record[field];
  if (value === null || value === undefined) return null;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`snapshot validation failed: ${label}.${field} must be a number or null`);
  }
  return value;
}

function readStringArray(
  record: Record<string, unknown>,
  field: string,
  label: string,
): readonly string[] {
  const value = record[field];
  if (!Array.isArray(value) || !value.every((entry) => typeof entry === 'string')) {
    throw new Error(`snapshot validation failed: ${label}.${field} must be a string array`);
  }
  return value as string[];
}

export function parseSnapshot(rawJson: string): MarketSnapshot {
  const parsed: unknown = JSON.parse(rawJson);
  const root = assertObjectRecord(parsed, 'root');

  const asOf = readRequiredString(root, 'as_of', 'root');
  const source = readRequiredString(root, 'source', 'root');
  const floorUsd = readFiniteNumber(root, 'floor_usd', 'root');
  const watchlist = readStringArray(root, 'watchlist', 'root');

  const rawProtocols = root.protocols;
  if (!Array.isArray(rawProtocols)) {
    throw new Error('snapshot validation failed: root.protocols must be an array');
  }

  const protocols: ProtocolEntry[] = rawProtocols.map((rawItem, idx) => {
    const label = `protocols[${idx}]`;
    const record = assertObjectRecord(rawItem, label);
    return {
      slug: readRequiredString(record, 'slug', label),
      name: readRequiredString(record, 'name', label),
      category: readNullableString(record, 'category', label),
      chains: readStringArray(record, 'chains', label),
      tvl_usd: readFiniteNumber(record, 'tvl_usd', label),
      change_7d: readNullableNumber(record, 'change_7d', label),
      mcap_usd: readNullableNumber(record, 'mcap_usd', label),
      listed_at: readNullableString(record, 'listed_at', label),
      gecko_id: readNullableString(record, 'gecko_id', label),
      symbol: readNullableString(record, 'symbol', label),
    };
  });

  return {
    as_of: asOf,
    source,
    floor_usd: floorUsd,
    protocols,
    watchlist,
  };
}

export function buildRadar(snapshot: MarketSnapshot): RadarOutput {
  const valuations = deriveCategoryValuationMultiples(snapshot.protocols);
  const watchlistSet = new Set(snapshot.watchlist);

  const scoredCandidates: Array<Omit<RankedProtocolRow, 'rank'>> = [];

  for (const entry of snapshot.protocols) {
    const onWatchlist = watchlistSet.has(entry.slug);
    if (!onWatchlist && !isEligiblePreTokenCandidate(entry)) {
      continue;
    }

    const ageDays = elapsedDaysSinceListing(snapshot.as_of, entry.listed_at);
    const categoryMultiple =
      entry.category !== null && valuations.byCategory.has(entry.category)
        ? valuations.byCategory.get(entry.category)!
        : valuations.globalMultiple;

    const sizeFactor = sizeDecay(entry.tvl_usd);
    const { boundedPct, multiplier: growthFactor } = weeklyBoost(entry.change_7d);
    const maturityFactor = seasoningCurve(ageDays);
    const breadthFactor = networkSpread(entry.chains);

    const rawImplied =
      entry.tvl_usd *
      categoryMultiple *
      sizeFactor *
      growthFactor *
      maturityFactor *
      breadthFactor;
    const impliedValueUsd = Math.max(1, Math.round(rawImplied));

    const breakdown: ModelBreakdown = {
      category_multiple: categoryMultiple,
      growth_pct: roundFourDecimals(boundedPct),
      growth_multiplier: roundFourDecimals(growthFactor),
      maturity_multiplier: roundFourDecimals(maturityFactor),
      size_factor: roundFourDecimals(sizeFactor),
      breadth_multiplier: roundFourDecimals(breadthFactor),
      age_days: ageDays,
    };

    scoredCandidates.push({
      slug: entry.slug,
      name: entry.name,
      category: entry.category,
      chains: [...entry.chains],
      tvl_usd: entry.tvl_usd,
      change_7d: entry.change_7d,
      mcap_usd: entry.mcap_usd,
      listed_at: entry.listed_at,
      gecko_id: entry.gecko_id,
      symbol: entry.symbol,
      token_status: 'pre-token',
      age_days: ageDays,
      implied_value_usd: impliedValueUsd,
      model: breakdown,
      farm_steps: composeFarmPlaybook(entry, ageDays),
    });
  }

  scoredCandidates.sort((left, right) => {
    if (right.implied_value_usd !== left.implied_value_usd) {
      return right.implied_value_usd - left.implied_value_usd;
    }
    return left.slug < right.slug ? -1 : left.slug > right.slug ? 1 : 0;
  });

  const board: RankedProtocolRow[] = scoredCandidates.map((candidate, index) => ({
    rank: index + 1,
    ...candidate,
  }));

  const dashboardRows: DashboardProtocolRow[] = board.map((row) => ({
    rank: row.rank,
    slug: row.slug,
    name: row.name,
    category: row.category,
    chains: row.chains,
    tvl_usd: row.tvl_usd,
    change_7d: row.change_7d,
    age_days: row.age_days,
    implied_value_usd: row.implied_value_usd,
    category_multiple: row.model.category_multiple,
    size_factor: row.model.size_factor,
    growth_multiplier: row.model.growth_multiplier,
    maturity_multiplier: row.model.maturity_multiplier,
    breadth_multiplier: row.model.breadth_multiplier,
  }));

  const liveBenchmarks = selectTopLiveBenchmarks(snapshot.protocols);
  const earlyCount = board.filter((row) => !watchlistSet.has(row.slug)).length;

  const radar: RadarPayload = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    model_version: 'radar-2',
    floor_usd: snapshot.floor_usd,
    watchlist_size: snapshot.watchlist.length,
    watchlist_slugs: [...snapshot.watchlist],
    board_size: board.length,
    early_size: earlyCount,
    live_size: liveBenchmarks.length,
    global_multiple: valuations.globalMultiple,
    model: { ...RADAR_PARAMETERS },
    rows: dashboardRows,
    live: liveBenchmarks,
  };

  return { board, radar };
}

export function boardIssue(
  board: readonly RankedProtocolRow[],
  snapshot: MarketSnapshot,
): string | null {
  if (board.length === 0) {
    return 'board contains zero rows';
  }

  const snapshotSlugs = new Set(snapshot.protocols.map((item) => item.slug));
  const seenBoardSlugs = new Set<string>();

  for (let idx = 0; idx < board.length; idx += 1) {
    const row = board[idx]!;
    const expectedRank = idx + 1;
    if (row.rank !== expectedRank) {
      return `row ${row.slug} has rank ${row.rank}, expected ${expectedRank}`;
    }
    if (!snapshotSlugs.has(row.slug)) {
      return `row ${row.slug} is not present in snapshot`;
    }
    if (seenBoardSlugs.has(row.slug)) {
      return `duplicate slug on board: ${row.slug}`;
    }
    seenBoardSlugs.add(row.slug);

    if (row.token_status !== 'pre-token') {
      return `row ${row.slug} has unexpected token_status ${String(row.token_status)}`;
    }
    if (row.gecko_id !== null || row.symbol !== null || row.mcap_usd !== null) {
      return `row ${row.slug} carries a live token field`;
    }
    if (!Number.isFinite(row.implied_value_usd) || row.implied_value_usd <= 0) {
      return `row ${row.slug} has non-positive implied_value_usd`;
    }
    if (idx > 0) {
      const previous = board[idx - 1]!;
      if (row.implied_value_usd > previous.implied_value_usd) {
        return `rows out of descending implied value order at ${row.slug}`;
      }
    }
    if (row.farm_steps.length !== 7) {
      return `row ${row.slug} has ${row.farm_steps.length} farm steps, expected 7`;
    }
    for (const step of row.farm_steps) {
      if (step.length < STEP_MIN_CHARS || step.length > STEP_MAX_CHARS) {
        return `row ${row.slug} has a farm step outside length bounds (${step.length} chars)`;
      }
    }
  }

  for (const requiredSlug of snapshot.watchlist) {
    if (!seenBoardSlugs.has(requiredSlug)) {
      return `watchlist protocol missing from board: ${requiredSlug}`;
    }
  }

  return null;
}

export function dataScript(radar: RadarPayload): string {
  const serialized = JSON.stringify(radar).replace(/</g, '\\u003c');
  return `window.RADAR = ${serialized};\n`;
}
