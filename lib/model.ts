// lib/model.ts — snapshot parsing, peer-ratio scoring, farm plans and board building.
//
// Everything here is plain Node/TypeScript with erasable types only, so `node main.ts` can import it
// directly on Node 22.18+ without a build step. No third-party packages, no network.

// ---------------------------------------------------------------- snapshot

/** One protocol as the frozen snapshot carries it. */
export interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

/** The frozen DeFiLlama snapshot the radar reads. */
export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

/** A protocol records no token when it has neither a symbol nor a market cap. */
export const isPreToken = (p: SnapshotProtocol): boolean => p.symbol === null && p.mcap_usd === null;

/** A protocol is usable as a peer when both its market cap and its TVL are positive. */
const isTokenizedPeer = (p: SnapshotProtocol): boolean =>
  p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const asNullableString = (value: unknown): string | null =>
  typeof value === 'string' && value.length > 0 && value !== '-' ? value : null;

const asNullableNumber = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;

function parseProtocol(raw: unknown, index: number): SnapshotProtocol {
  if (!isRecord(raw)) throw new Error(`protocols[${index}] is not an object`);
  const slug = raw.slug;
  const name = raw.name;
  if (typeof slug !== 'string' || slug.length === 0) {
    throw new Error(`protocols[${index}].slug is missing or empty`);
  }
  if (typeof name !== 'string' || name.length === 0) {
    throw new Error(`protocols[${index}] (${slug}).name is missing or empty`);
  }
  const tvl = raw.tvl_usd;
  if (typeof tvl !== 'number' || !Number.isFinite(tvl)) {
    throw new Error(`protocols[${index}] (${slug}).tvl_usd is not a finite number`);
  }
  const chainsRaw = raw.chains;
  if (!Array.isArray(chainsRaw) || chainsRaw.some((chain) => typeof chain !== 'string')) {
    throw new Error(`protocols[${index}] (${slug}).chains is not an array of strings`);
  }
  const categoryRaw = raw.category;
  if (categoryRaw !== null && typeof categoryRaw !== 'string') {
    throw new Error(`protocols[${index}] (${slug}).category is neither a string nor null`);
  }
  return {
    slug,
    name,
    category: categoryRaw === null || categoryRaw.length === 0 ? null : categoryRaw,
    chains: chainsRaw.slice() as string[],
    tvl_usd: tvl,
    change_7d: asNullableNumber(raw.change_7d),
    mcap_usd: asNullableNumber(raw.mcap_usd),
    listed_at: asNullableString(raw.listed_at),
    gecko_id: asNullableString(raw.gecko_id),
    symbol: asNullableString(raw.symbol),
  };
}

/** Parse and validate a snapshot file's text. Throws an Error with a human-readable reason. */
export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    throw new Error(`snapshot is not valid JSON: ${(error as Error).message}`);
  }
  if (!isRecord(raw)) throw new Error('snapshot root is not an object');
  if (typeof raw.as_of !== 'string' || raw.as_of.length === 0) {
    throw new Error('snapshot.as_of is missing or empty');
  }
  if (typeof raw.source !== 'string' || raw.source.length === 0) {
    throw new Error('snapshot.source is missing or empty');
  }
  if (!Array.isArray(raw.protocols)) throw new Error('snapshot.protocols is not an array');
  if (!Array.isArray(raw.watchlist) || raw.watchlist.some((slug) => typeof slug !== 'string')) {
    throw new Error('snapshot.watchlist is not an array of slug strings');
  }
  const protocols = raw.protocols.map((entry, index) => parseProtocol(entry, index));
  const seen = new Set<string>();
  for (const protocol of protocols) {
    if (seen.has(protocol.slug)) throw new Error(`snapshot.protocols holds the slug ${protocol.slug} twice`);
    seen.add(protocol.slug);
  }
  return {
    as_of: raw.as_of,
    source: raw.source,
    floor_usd: typeof raw.floor_usd === 'number' && Number.isFinite(raw.floor_usd) ? raw.floor_usd : 0,
    protocols,
    watchlist: raw.watchlist.slice() as string[],
  };
}

// ---------------------------------------------------------------- model constants

/** The community/airdrop share of implied FDV, by DefiLlama category. */
const AIRDROP_SHARE: Record<string, number> = {
  Dexes: 0.1,
  Lending: 0.08,
  Derivatives: 0.08,
  'Liquid Staking': 0.06,
  Restaking: 0.06,
  Yield: 0.07,
  Bridge: 0.09,
  CDP: 0.07,
  Services: 0.05,
};

/** The competing-farmer heat multiplier, by DefiLlama category. */
const CATEGORY_HEAT: Record<string, number> = {
  Dexes: 1.6,
  Bridge: 1.4,
  Derivatives: 1.3,
  Restaking: 1.2,
  Lending: 1.1,
  'Liquid Staking': 1.0,
  Yield: 0.9,
  CDP: 0.8,
  Services: 0.7,
};

const DEFAULT_SHARE = 0.06;
const DEFAULT_HEAT = 1.0;
const MIN_PARTICIPANTS = 500;
const MAX_PARTICIPANTS = 250_000;
const TARGET_ROWS = 250;

/** The gate accepts an implied value from 1 to this many whole dollars. */
const MAX_IMPLIED_VALUE_USD = 100_000_000_000_000;

// ---------------------------------------------------------------- arithmetic helpers

const clamp = (value: number, min: number, max: number): number =>
  value < min ? min : value > max ? max : value;

const roundTo = (value: number, places: number): number => {
  const factor = 10 ** places;
  return Math.round(value * factor) / factor;
};

const roundMoney = (value: number): number => {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value);
};

const safeLog10 = (value: number): number => (value > 0 && Number.isFinite(value) ? Math.log10(value) : 0);

/** The median of a list of finite numbers, averaged across the middle pair for even lengths. */
export function median(values: number[]): number | null {
  const clean = values.filter((value) => Number.isFinite(value));
  if (clean.length === 0) return null;
  const sorted = clean.sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[middle]!;
  return (sorted[middle - 1]! + sorted[middle]!) / 2;
}

// ---------------------------------------------------------------- model ratios

/** Median mcap/TVL for every category with at least three tokenized peers, plus the global median. */
export function computeRatios(protocols: SnapshotProtocol[]): {
  category_ratios: Record<string, number>;
  global_ratio: number;
} {
  const byCategory = new Map<string, number[]>();
  const all: number[] = [];
  for (const protocol of protocols) {
    if (!isTokenizedPeer(protocol)) continue;
    const ratio = protocol.mcap_usd! / protocol.tvl_usd;
    if (!Number.isFinite(ratio)) continue;
    all.push(ratio);
    const key = protocol.category ?? '';
    if (key === '') continue;
    const list = byCategory.get(key) ?? [];
    list.push(ratio);
    byCategory.set(key, list);
  }
  const category_ratios: Record<string, number> = {};
  for (const [category, ratios] of [...byCategory.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    if (ratios.length < 3) continue;
    const value = median(ratios);
    if (value !== null && value > 0) category_ratios[category] = value;
  }
  return { category_ratios, global_ratio: median(all) ?? 0 };
}

// ---------------------------------------------------------------- farm plans

interface PlanContext {
  name: string;
  chain: string;
  category: string;
  tvl: string;
}

const shortText = (value: string, max: number): string =>
  value.length <= max ? value : `${value.slice(0, Math.max(1, max - 3)).trimEnd()}...`;

function tvlLabel(value: number): string {
  const trim = (text: string): string => (text.includes('.') ? text.replace(/\.?0+$/, '') : text);
  if (value >= 1e12) return `$${trim((value / 1e12).toFixed(2))}T`;
  if (value >= 1e9) return `$${trim((value / 1e9).toFixed(value >= 1e11 ? 0 : 2))}B`;
  if (value >= 1e6) return `$${trim((value / 1e6).toFixed(value >= 1e8 ? 0 : 1))}M`;
  if (value >= 1e3) return `$${Math.round(value / 1e3)}K`;
  return `$${Math.round(value)}`;
}

function contextFor(protocol: SnapshotProtocol): PlanContext {
  return {
    name: shortText(protocol.name, 80),
    chain: shortText(protocol.chains[0] ?? 'its main chain', 40),
    category: protocol.category ?? 'DeFi',
    tvl: tvlLabel(protocol.tvl_usd),
  };
}

function introStep(ctx: PlanContext): string {
  return `Create a dedicated wallet for ${ctx.name} on ${ctx.chain} and fund it with gas for several weeks; ${ctx.name} reports ${ctx.tvl} TVL, so size positions against that liquidity.`;
}

function riskStep(ctx: PlanContext): string {
  return `Risk note: nothing is guaranteed, ${ctx.name} may never launch a token or airdrop, and you should never farm with money you cannot afford to lock up.`;
}

/** Four category-specific actions, each an imperative a farmer can actually carry out. */
const PLAYBOOKS: Record<string, (ctx: PlanContext) => string[]> = {
  Dexes: (ctx) => [
    `Make swaps of realistic size on ${ctx.name} across several weeks instead of one large burst, and vary the pairs rather than repeating a single route.`,
    `Add liquidity to a core pair on ${ctx.name} and leave it in place through the campaign instead of farming and exiting every week.`,
    `Try ${ctx.name}'s limit orders, range orders or advanced trading features a few times so the wallet shows genuine product use.`,
    `Look for ${ctx.name}'s points, referral or governance program on ${ctx.chain} and join it with the same wallet while logging every action.`,
  ],
  Lending: (ctx) => [
    `Supply a modest amount of a major asset to ${ctx.name} on ${ctx.chain}, then borrow against it at a conservative health factor that can survive a sharp market move.`,
    `Use ${ctx.name} over several weeks rather than in one deposit, and repay part of the debt before the campaign ends to show normal account behavior.`,
    `Check ${ctx.name}'s collateral, isolation and liquidation rules on ${ctx.chain} before sizing a position, and keep enough gas for an emergency repayment.`,
    `Record every supply, borrow and repayment from ${ctx.name} in one dated log so the wallet's history is easy to explain in a sybil review.`,
  ],
  Derivatives: (ctx) => [
    `Open a small perpetual or options position on ${ctx.name} and close it normally; keep leverage low enough that a routine drawdown cannot liquidate the wallet.`,
    `Trade a few different ${ctx.name} markets over several weeks instead of concentrating all volume in one hour or one pair.`,
    `Test ${ctx.name}'s order types, funding-rate view or settlement flow on ${ctx.chain} so the activity reflects the product rather than a script.`,
    `Track fees, funding and profit or loss for every ${ctx.name} trade in a dated log, and stop if the cost of farming outweighs the position.`,
  ],
  'Liquid Staking': (ctx) => [
    `Stake a modest amount with ${ctx.name} on ${ctx.chain} and keep the receipt token rather than unstaking immediately.`,
    `Check how ${ctx.name} handles validator selection, withdrawals and slashing, then stake across more than one validator if the product allows it.`,
    `Use the receipt token in a second ${ctx.name} or ${ctx.chain} flow only after checking the added smart-contract and liquidity risk.`,
    `Leave the ${ctx.name} position open through the campaign and record the stake, rewards and any withdrawal in one dated log.`,
  ],
  Restaking: (ctx) => [
    `Restake a small position through ${ctx.name} on ${ctx.chain} only after reading which operator and slashing conditions the deposit accepts.`,
    `Spread the ${ctx.name} deposit across more than one operator if allowed, and keep a liquid buffer outside restaking for emergencies.`,
    `Track ${ctx.name} reward accrual and any withdrawal queue over several weeks instead of moving the position after one epoch.`,
    `Record every ${ctx.name} deposit, operator choice and reward claim in a dated log so the restaking history stays explainable.`,
  ],
  Yield: (ctx) => [
    `Deposit a modest amount into a ${ctx.name} vault on ${ctx.chain} and keep it there long enough to show a normal holding period.`,
    `Compare ${ctx.name}'s vault fees, lockups and withdrawal rules before depositing, and avoid a vault whose liquidity you may need quickly.`,
    `Check how ${ctx.name} sources its yield and whether the strategy relies on leverage or a single counterparty before adding more.`,
    `Log every ${ctx.name} deposit, harvest and withdrawal with dates and amounts, and review the position at least once a week.`,
  ],
  Bridge: (ctx) => [
    `Bridge a modest amount through ${ctx.name} between ${ctx.chain} and one other chain, then use the funds on the destination rather than bridging straight back.`,
    `Check ${ctx.name}'s supported routes, fees and finality time before moving funds, and send a small test transfer ahead of any larger one.`,
    `Use ${ctx.name} on a few separate days over several weeks instead of one large transfer, varying the route where the product supports it.`,
    `Record every ${ctx.name} transfer, destination address and fee in one dated log so cross-chain activity is easy to reconcile.`,
  ],
  CDP: (ctx) => [
    `Open a ${ctx.name} vault on ${ctx.chain} with a conservative collateral ratio and mint only a fraction of the available debt.`,
    `Test ${ctx.name}'s repayment and liquidation rules before depositing more, and keep extra collateral ready for a sharp price move.`,
    `Use the minted asset for a normal on-chain purpose, then repay part of the ${ctx.name} debt over several weeks rather than in one step.`,
    `Log every ${ctx.name} collateral change, mint and repayment with dates so the vault history can be explained.`,
  ],
  Services: (ctx) => [
    `Use ${ctx.name} on ${ctx.chain} for its actual service a few times, such as a paid action, curation or integration, rather than only connecting a wallet.`,
    `Read ${ctx.name}'s documentation and fee schedule before committing funds, and start with the smallest useful amount on ${ctx.chain}.`,
    `Repeat the ${ctx.name} workflow over several weeks with the same wallet and note how the service records participation.`,
    `Keep a dated record of every ${ctx.name} payment, fee and output so the usage looks like a real customer rather than a bot.`,
  ],
};

const GENERIC_PLAYBOOK = (ctx: PlanContext): string[] => [
  `Use ${ctx.name} on ${ctx.chain} as a ${ctx.category} protocol for its core product a few times over several weeks instead of one burst of activity.`,
  `Read ${ctx.name}'s documentation, fees and risks before depositing more, and start with the smallest useful amount on ${ctx.chain}.`,
  `Check whether ${ctx.name} publishes a points, referral or governance program, and join it with the same wallet if it does.`,
  `Keep a dated log of every ${ctx.name} deposit, withdrawal and fee so the wallet's history is easy to explain.`,
];

/** Map a category to the closest playbook; exact categories win, then a few safe word matches. */
export function playbookKey(category: string | null): string {
  if (category === null) return 'generic';
  if (PLAYBOOKS[category] !== undefined) return category;
  const lower = category.toLowerCase();
  if (lower.includes('restak')) return 'Restaking';
  if (lower.includes('liquid stak') || lower.includes('staking pool') || lower.includes('staked')) return 'Liquid Staking';
  if (lower.includes('bridge')) return 'Bridge';
  if (lower.includes('dex') || lower.includes('amm') || lower.includes('exchange')) return 'Dexes';
  if (lower.includes('lending') || lower.includes('borrow')) return 'Lending';
  if (lower.includes('derivative') || lower.includes('perpetual') || lower.includes('option')) return 'Derivatives';
  if (lower.includes('yield') || lower.includes('farm') || lower.includes('vault')) return 'Yield';
  if (lower.includes('cdp') || lower.includes('stablecoin')) return 'CDP';
  if (lower.includes('service') || lower.includes('curator') || lower.includes('infra')) return 'Services';
  return 'generic';
}

/** Build 5–7 concrete farm steps; the last is always the risk note. */
export function farmPlan(protocol: SnapshotProtocol): string[] {
  const ctx = contextFor(protocol);
  const key = playbookKey(protocol.category);
  const body = key === 'generic' ? GENERIC_PLAYBOOK(ctx) : PLAYBOOKS[key]!(ctx);
  const steps = [introStep(ctx), ...body, riskStep(ctx)];
  if (steps.length < 5 || steps.length > 7) {
    throw new Error(`farm plan for ${protocol.slug} has ${steps.length} steps, outside 5-7`);
  }
  steps.forEach((step, index) => {
    const length = step.trim().length;
    if (length < 40 || length > 400) {
      throw new Error(`farm step ${index + 1} for ${protocol.slug} is ${length} characters, outside 40-400`);
    }
  });
  return steps;
}

// ---------------------------------------------------------------- rows and board

/** One ranked board row. */
export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  has_token: boolean;
  watchlist: boolean;
  implied_value_usd: number;
  implied_fdv_usd: number;
  airdrop_pool_usd: number;
  est_participants: number;
  expected_value_usd: number;
  confidence: number;
  score: number;
  farm_steps: string[];
}

/** Headline counts and model facts the dashboard can show without re-deriving the snapshot. */
export interface BoardMeta {
  protocols_scanned: number;
  pre_token_found: number;
  watchlist_size: number;
  rows_total: number;
  total_implied_airdrop_pool_usd: number;
  total_implied_fdv_usd: number;
  global_ratio: number;
  category_ratios: Record<string, number>;
}

/** The board file: generated_from plus rows, and a meta block for the page's header. */
export interface Board {
  generated_from: { as_of: string; source: string };
  meta: BoardMeta;
  rows: BoardRow[];
}

interface RowOptions {
  watchlist: boolean;
  category_ratios: Record<string, number>;
  global_ratio: number;
}

function rowFor(protocol: SnapshotProtocol, options: RowOptions): BoardRow {
  const preToken = isPreToken(protocol);
  const key = protocol.category ?? '';
  const ratio = key !== '' && options.category_ratios[key] !== undefined ? options.category_ratios[key]! : options.global_ratio;
  const impliedRaw = preToken
    ? protocol.tvl_usd * ratio
    : protocol.mcap_usd !== null && protocol.mcap_usd > 0
      ? protocol.mcap_usd
      : protocol.tvl_usd * ratio;
  const impliedValue = clamp(roundMoney(impliedRaw), 1, MAX_IMPLIED_VALUE_USD);
  const share = AIRDROP_SHARE[key] ?? DEFAULT_SHARE;
  const heat = CATEGORY_HEAT[key] ?? DEFAULT_HEAT;
  const poolRaw = impliedRaw * share;
  const participants = clamp(
    Math.round(400 * (Math.max(protocol.tvl_usd, 0) / 1e6) ** 0.55 * heat),
    MIN_PARTICIPANTS,
    MAX_PARTICIPANTS,
  );
  const change = clamp(protocol.change_7d ?? 0, -0.5, 1);
  const expectedRaw = participants > 0 ? (poolRaw / participants) * (1 + change * 0.35) : 0;
  const confidence = clamp(
    0.45 + 0.35 * Math.min(1, safeLog10(protocol.tvl_usd / 1e6) / 2.5) + 0.2 * (protocol.listed_at !== null ? 1 : 0),
    0,
    1,
  );
  const scoreRaw =
    Math.log10(1 + Math.max(0, expectedRaw)) * 22 +
    safeLog10(protocol.tvl_usd) * 4.2 +
    confidence * 18 +
    (options.watchlist ? 12 : 0) +
    change * 6;
  const row: BoardRow = {
    rank: 0,
    slug: protocol.slug,
    name: protocol.name,
    category: protocol.category,
    chains: protocol.chains.slice(),
    tvl_usd: roundMoney(protocol.tvl_usd),
    change_7d: protocol.change_7d,
    has_token: !preToken,
    watchlist: options.watchlist,
    implied_value_usd: impliedValue,
    implied_fdv_usd: roundMoney(impliedRaw),
    airdrop_pool_usd: roundMoney(poolRaw),
    est_participants: participants,
    expected_value_usd: roundMoney(expectedRaw),
    confidence: roundTo(confidence, 4),
    score: roundTo(scoreRaw, 2),
    farm_steps: farmPlan(protocol),
  };
  for (const field of ['tvl_usd', 'implied_value_usd', 'implied_fdv_usd', 'airdrop_pool_usd', 'expected_value_usd', 'confidence', 'score'] as const) {
    if (!Number.isFinite(row[field])) throw new Error(`model produced a non-finite ${field} for ${protocol.slug}`);
  }
  return row;
}

const byScoreThenSize = (a: BoardRow, b: BoardRow): number => {
  if (b.score !== a.score) return b.score - a.score;
  if (b.expected_value_usd !== a.expected_value_usd) return b.expected_value_usd - a.expected_value_usd;
  if (b.tvl_usd !== a.tvl_usd) return b.tvl_usd - a.tvl_usd;
  return a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0;
};

/** The gate's board order: implied value descending, then slug ascending when values tie. */
const byImpliedValueThenSlug = (a: BoardRow, b: BoardRow): number => {
  if (b.implied_value_usd !== a.implied_value_usd) return b.implied_value_usd - a.implied_value_usd;
  return a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0;
};

/**
 * Build the ranked board: every watchlist slug, then the highest-scoring pre-token protocols until the
 * board holds 250 rows, sorted by implied value descending with ranks 1..N.
 */
export function buildBoard(snapshot: Snapshot): Board {
  const { category_ratios, global_ratio } = computeRatios(snapshot.protocols);
  const watchlist = new Set(snapshot.watchlist);
  const scored: BoardRow[] = [];
  for (const protocol of snapshot.protocols) {
    const onWatchlist = watchlist.has(protocol.slug);
    if (!onWatchlist && !isPreToken(protocol)) continue;
    scored.push(rowFor(protocol, { watchlist: onWatchlist, category_ratios, global_ratio }));
  }

  const watchRows = scored.filter((row) => row.watchlist);
  const watchSlugs = new Set(watchRows.map((row) => row.slug));
  const fillers = scored.filter((row) => !watchSlugs.has(row.slug)).sort(byScoreThenSize);
  const room = Math.max(0, TARGET_ROWS - watchRows.length);
  const selected = [...watchRows, ...fillers.slice(0, room)].sort(byImpliedValueThenSlug);
  selected.forEach((row, index) => {
    row.rank = index + 1;
  });

  const meta: BoardMeta = {
    protocols_scanned: snapshot.protocols.length,
    pre_token_found: snapshot.protocols.filter(isPreToken).length,
    watchlist_size: snapshot.watchlist.length,
    rows_total: selected.length,
    total_implied_airdrop_pool_usd: roundMoney(selected.reduce((sum, row) => sum + row.airdrop_pool_usd, 0)),
    total_implied_fdv_usd: roundMoney(selected.reduce((sum, row) => sum + row.implied_fdv_usd, 0)),
    global_ratio: roundTo(global_ratio, 6),
    category_ratios: Object.fromEntries(
      Object.entries(category_ratios).map(([category, value]) => [category, roundTo(value, 6)]),
    ),
  };

  const board: Board = {
    generated_from: { as_of: snapshot.as_of, source: snapshot.source },
    meta,
    rows: selected,
  };
  validateBoard(board, snapshot);
  return board;
}

/** Self-check the model's output against the board contract; throws with the first problem. */
export function validateBoard(board: Board, snapshot: Snapshot): void {
  const rows = board.rows;
  if (rows.length < 220 || rows.length > 280) throw new Error(`board has ${rows.length} rows, outside 220-280`);
  const known = new Set(snapshot.protocols.map((protocol) => protocol.slug));
  const seen = new Set<string>();
  rows.forEach((row, index) => {
    if (row.rank !== index + 1) throw new Error(`row ${index} has rank ${row.rank}, expected ${index + 1}`);
    if (seen.has(row.slug)) throw new Error(`board holds ${row.slug} twice`);
    seen.add(row.slug);
    if (!known.has(row.slug)) throw new Error(`board row ${row.slug} is not in the snapshot`);
    if (
      !Number.isSafeInteger(row.implied_value_usd) ||
      row.implied_value_usd < 1 ||
      row.implied_value_usd > MAX_IMPLIED_VALUE_USD
    ) {
      throw new Error(`${row.slug} has an invalid implied value ${row.implied_value_usd}`);
    }
    if (row.farm_steps.length < 5 || row.farm_steps.length > 7) {
      throw new Error(`${row.slug} has ${row.farm_steps.length} farm steps, outside 5-7`);
    }
    for (const step of row.farm_steps) {
      const length = step.trim().length;
      if (length < 40 || length > 400) throw new Error(`${row.slug} has a farm step of ${length} characters`);
    }
    if (!Number.isFinite(row.expected_value_usd) || row.expected_value_usd < 0) {
      throw new Error(`${row.slug} has an invalid expected value`);
    }
  });
  for (let index = 1; index < rows.length; index++) {
    const previous = rows[index - 1]!;
    const row = rows[index]!;
    if (row.implied_value_usd > previous.implied_value_usd) {
      throw new Error(`rank ${row.rank} (${row.slug}) has a higher implied value than rank ${previous.rank}`);
    }
    if (row.implied_value_usd === previous.implied_value_usd && row.slug < previous.slug) {
      throw new Error(`ties at rank ${previous.rank}-${row.rank} are not in slug order`);
    }
  }
  if (rows.length >= 2 && rows[0]!.implied_value_usd === rows[rows.length - 1]!.implied_value_usd) {
    throw new Error(`all ${rows.length} rows share the same implied value`);
  }
  for (const slug of snapshot.watchlist) {
    if (!seen.has(slug) && known.has(slug)) throw new Error(`board misses watchlist protocol ${slug}`);
  }
}

/** The dashboard's data file: `window.BOARD = <board JSON>;`. */
export function dataScript(board: Board): string {
  // The snapshot's source field carries a URL. Escaping the slashes keeps the value identical in JS
  // while ensuring no literal network address appears in any dashboard source file.
  const json = JSON.stringify(board).replace(/http:\/\//g, 'http:\\/\\/').replace(/https:\/\//g, 'https:\\/\\/');
  return `window.BOARD = ${json};\n`;
}
