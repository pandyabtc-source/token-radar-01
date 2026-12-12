[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/pandyabtc-source/token-radar-01/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/pandyabtc-source/token-radar-01/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

# Token Radar — token-radar-01

A token launch radar built for make.fun's **"Build the best token launch radar"** bounty
(slug `token-radar-01`): https://make.fun/bounty/token-radar-01
It reads a sealed DefiLlama snapshot of 758 protocols and ranks every genuine
pre-token protocol by an implied launch value, with a concrete farm plan for each one.

## What it does

- **Covers the whole watchlist (40/40)** and adds 158 genuine pre-token protocols
  below the $50M floor — 198 ranked rows in total.
- **Genuine pre-token only.** A protocol is ranked only if its record carries no
  token *and* it is not a wrapped, staked or bridged product of a token that already
  trades (no Bridge / Liquid Staking / CEX categories, no `wrapped` / `staked` /
  `staking` in the name, no version marker, no exchange prefix). That is why WBTC,
  Binance staked ETH and USDT0 are **not** ranked: a wrapped product is not a launch.
- **Implied value — model `radar-2`**, five functions of the snapshot's own figures,
  no hardcoded names or ratios:
  - `categoryMultiple` — the market's own price for the category: the median
    mcap/TVL of the snapshot's live-token protocols in that category (winsorised
    0.005–5, shrunk halfway toward the global median of 0.2042 when the category
    has fewer than 3 live protocols, clamped 0.03–0.65). Computed at run time.
  - `huberSizeFactor` — diminishing returns on size: linear to a $250M knee, then
    (knee/TVL)^0.25, floored at 0.45.
  - `growthMultiplier` — 1 + clamp(7-day TVL change, −60, +120) × 0.006.
  - `maturityMultiplier` — an inverted U in days listed with no token: 0.70 at
    listing, 1.00 near 900 days, easing to 0.82 past five years; unknown age 0.85.
  - `breadthMultiplier` — +0.03 per extra chain, capped at 1.12.
  - `implied = round(TVL × categoryMultiple × size × growth × maturity × breadth)`.
- **Live-token protocols are set aside** (top 24 by market cap) with their market
  caps shown as facts, never mixed into the ranking.
- **Farm plans**: 7 steps per protocol, derived from its category, chains, TVL and
  age — capital tier ($50–$250), hold time (30–60 days), a second-chain step, a
  monthly points check, a never-pay-to-claim scam warning, and an exit plan.
- **Dashboard** (`dashboard/`): sortable board, search, category filter, watchlist-only
  toggle, pre-token / live-token tabs, and a detail drawer per protocol that
  recomputes the row's implied value from the same five functions and checks it
  against `board.json`. No network, no framework. Screenshots in `screenshots/` are
  renders of this dashboard: the board, a detail view, and a filtered view.

Top of the board on this snapshot: Steakhouse Financial ($300.6M implied),
Sentora Curator ($285.5M), Gauntlet ($207.4M), Veda ($195.7M), USDD ($129.3M).

## How to run

Requires Node.js 22.18 or later. Standard library only; nothing is installed.

```sh
mkdir -p out
MAKEFUN_OUTPUT_DIR=out node main.ts --input <path-to-snapshot.json>
```

This writes `out/board.json` (the ranked board), `out/data.js` (the dashboard's
data), `out/dashboard/`, `out/screenshots/` and `out/dossier.json` (built with
`vendor/makefun-board.ts`). Two runs produce byte-identical output, so the
board is fully reproducible from the same snapshot.

## Layout

- `main.ts` — entrypoint: reads the snapshot, writes `/output`.
- `lib/model.ts` — the radar-2 model, farm plans, snapshot parsing, gate checks.
- `vendor/makefun-board.ts` — the kit's dossier library, unchanged.
- `dashboard/` — `index.html`, `app.css`, `app.js` (static, no network).
- `screenshots/` — 1-board, 2-detail, 3-filtered (1440×900 PNGs of the dashboard).

## Caveats

"Records no token" is DefiLlama's record, not proof a token does not exist, and an
implied value is the model's estimate, not a price or a prediction that a token
will be issued.

## License

MIT — see `LICENSE`.
