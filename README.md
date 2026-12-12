[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/liaowenliao/token-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/liaowenliao/token-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

# Token Launch Radar

A token-launch radar for DeFi: it reads one frozen snapshot of protocols, finds the protocols that
record no token yet, estimates what a future token could be worth, ranks the ones worth watching, and
turns each into a concrete farm checklist. It ships with a static, self-contained dashboard.

The radar does not predict launches and does not promise airdrops. It is a research board built from
the snapshot's TVL, peer valuations, category behaviour and momentum.

## Run

Node 22.18 or newer (this repository is developed on Node 24). No dependencies, no build step, no
network access.

```sh
MAKEFUN_OUTPUT_DIR=/tmp/radar-out node main.ts --input ../kit-radar/input/snapshot.json
```

`--input` accepts either the snapshot file itself or a directory containing `snapshot.json`; it defaults
to `/input`. The output directory comes from `MAKEFUN_OUTPUT_DIR` and defaults to `/output`. A missing
snapshot exits non-zero with a message on stderr.

To open the dashboard from the output tree:

```sh
# Serve /tmp/radar-out with any static file server, then open dashboard/index.html.
```

The page also works from the copied `dashboard/` folder alone, because the run writes the board to
`dashboard/data.js` as well as to `data.js` at the output root. It loads `../data.js` first and falls
back to `./data.js`. There is no `fetch`, no XHR and no external request of any kind.

## What it writes

| File | Contents |
| --- | --- |
| `board.json` | `generated_from` (`as_of`, `source`), `meta` counts and the `rows` array. |
| `data.js` | `window.BOARD = <board JSON>;` for the dashboard. |
| `dashboard/` | A fresh copy of the page plus `data.js`, so the folder is self-contained. |
| `screenshots/` | A fresh copy of the repository's screenshots directory. |
| `dossier.json` | `buildDossier` output from `vendor/makefun-board.ts` over the output tree. |

## The model

A protocol is **pre-token** when both `symbol` and `mcap_usd` are null. Everything else on the board
is either a watchlist protocol or excluded.

1. **Peer ratio.** For every category with at least three tokenized peers (`mcap_usd > 0` and
   `tvl_usd > 0`), take the median `mcap_usd / tvl_usd`. The global ratio is the median over all
   tokenized peers. A pre-token protocol's implied FDV is its TVL times its category ratio, falling
   back to the global ratio.
2. **Airdrop pool.** Multiply implied FDV by the category's community share: Dexes 0.10, Bridge 0.09,
   Lending 0.08, Derivatives 0.08, Yield 0.07, CDP 0.07, Liquid Staking 0.06, Restaking 0.06,
   Services 0.05, and 0.06 for any other category.
3. **Competing farmers.** `clamp(round(400 * (tvl_usd / 1e6)^0.55 * category_heat), 500, 250000)`,
   with heat Dexes 1.6, Bridge 1.4, Derivatives 1.3, Restaking 1.2, Lending 1.1, Liquid Staking 1.0,
   Yield 0.9, CDP 0.8, Services 0.7 and 1.0 elsewhere.
4. **Expected value.** `airdrop_pool / participants`, then multiplied by
   `1 + clamp(change_7d, -0.5, 1.0) * 0.35`.
5. **Confidence.** `0.45 + 0.35 * min(1, log10(tvl_usd / 1e6) / 2.5) + 0.2 * listed_at`, clamped to
   `0..1`.
6. **Score.** `log10(1 + expected_value) * 22 + log10(tvl_usd) * 4.2 + confidence * 18 +
   watchlist_bonus (12) + clamp(change_7d, -0.5, 1.0) * 6`, rounded to two decimals.

Money fields are rounded to whole dollars. Rows carry the rank, protocol identity, category, chains,
TVL, 7-day change, token flag, watchlist flag, implied value (`implied_value_usd`, the same whole-dollar
figure as implied FDV), implied FDV, airdrop pool, estimated farmers, expected value per farmer,
confidence, score and farm steps.

The board includes every watchlist slug that exists in the snapshot, then fills with the
highest-scoring pre-token protocols to 250 rows, and ranks by implied value descending with a slug
ascending tie-break. Tokenized non-watchlist protocols are excluded. The dashboard's default view
shows that board order.

## Farm plans

Every row gets 5–7 imperative steps from a category playbook (Dexes, Lending, Derivatives, Liquid
Staking, Restaking, Yield, Bridge, CDP, Services, plus a chain/category-aware generic fallback). The
steps name the protocol, its primary chain and its TVL, and end with a risk note: nothing is
guaranteed, a token or airdrop may never happen, and no one should farm with money they cannot afford
to lock up.

## Dashboard

Dark radar theme with four parts:

- **Header** — snapshot date, protocols scanned, pre-token protocols found, watchlist size and the
  board's total implied airdrop pool.
- **Methodology strip** — peer-ratio FDV, category share, participant estimate and momentum.
- **Board** — search, category and chain filters, sortable columns, watchlist badges, color-coded 7-day
  change, implied FDV, expected value per farmer and confidence bars. Clicking a row opens its detail.
- **Detail panel** — metrics and a numbered farm checklist. Closing it returns to the board.
- **Footer** — the snapshot's source line and the not-financial-advice note.

State is reflected in query parameters so a view can be linked or captured: `?q=`, `?category=`,
`?chain=`, `?slug=`, `?sort=` and `?dir=`. The three screenshot views are documented in
[`scripts/SHOOT.md`](scripts/SHOOT.md).

### Screenshots

The repository ships the three rendered 1440×900 captures described in `scripts/SHOOT.md`, and every
run copies them into the output tree. Because `buildDossier` refuses an empty screenshots directory, a
run whose `screenshots/` holds no captures writes a single transparent `placeholder.png` in the
**output** screenshots directory so it can still produce `dossier.json`; a run with captures skips the
placeholder.

## Layout

```
main.ts                 entrypoint: input, board, copies, dossier
lib/model.ts            parsing, ratios, scoring, farm plans, board building
dashboard/index.html    page shell and methodology strip
dashboard/app.css       dark radar styling
dashboard/app.js        rendering, filtering, sorting, detail panel
screenshots/*.png       the three rendered capture views
scripts/SHOOT.md        how the three captures were staged
vendor/                 vendored make.fun dossier library (unmodified)
LICENSE                 MIT
```

## Validation

The self-test run and its checks are recorded in [`RESULT.md`](RESULT.md).

## License

MIT, copyright (c) 2026 liaowenliao. See [`LICENSE`](LICENSE).
