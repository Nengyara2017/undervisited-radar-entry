# Undervisited Radar

![make.fun](https://make.fun/badge/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4.svg)
![rank](https://make.fun/badge/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4/Nengyara2017/undervisited-radar-entry/rank.svg)
![reward](https://make.fun/badge/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4/Nengyara2017/undervisited-radar-entry/reward.svg)

An offline forecaster for make.fun's "Undervisited Radar: Rank the Next Roblox Breakout" bounty. It reads one JSON snapshot of Roblox game records from `/input/<id>.in` and writes a ranked shortlist of game ids to `/output/<id>.out`.

## How it works

`main.ts` (Node.js 22, no dependencies, no network) scores every eligible game — visits under 25,000 — with a logistic regression fitted on the kit's 12 public practice snapshots. Features:

- the game's 14-day visit trajectory: a robust Theil-Sen trend, the sustained recent level (median of the last 3 days), and a spike penalty for one-day outliers that fade within days;
- staying power: the share of visits that became favorites, and the average session length;
- age, total visits, and headroom to the 100,000-visit breakout line;
- a robust 30-day projection of total visits;
- two platform-level features measured on the snapshot's established games, which reveal the kind of week: quiet, normal, viral, or a week where nothing breaks out.

The pick threshold adapts to the week kind, so a falling platform yields an empty list (the only way to pass a no-breakout week) while a rising platform yields up to 10 picks. A trajectory-clearance guard applies on top: a pick's 30-day projection must at least double its current visits and its sustain must be at least 0.4. The program is fully deterministic: no clock, no randomness, no network — two runs write byte-identical output.

## Practice results

Mean score 0.636 across the 12 practice snapshots, with 10 of 12 tests passed at the 0.4 bar. All three no-breakout weeks were correctly answered with an empty list.

## Run it locally

```sh
mkdir -p /tmp/in /tmp/out
cp <kit>/examples/input/*.in /tmp/in/
MAKEFUN_INPUT_DIR=/tmp/in MAKEFUN_OUTPUT_DIR=/tmp/out node main.ts
```

Score an answer with the kit's checker:

```sh
node <kit>/examples/reference/checker/pack/main.ts \
  <kit>/examples/input/p01.in <kit>/examples/reference/p01.out /tmp/out/p01.out
```
