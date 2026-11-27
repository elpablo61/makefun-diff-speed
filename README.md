# makefun-diff, faster

[![diff-speed-01-run-20261126](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)
[![rank](https://make.fun/badge/diff-speed-01-run-20261126/elpablo61/makefun-diff-speed/rank.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)
[![entries](https://make.fun/badge/diff-speed-01-run-20261126/elpablo61/makefun-diff-speed/entries.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)
[![reward](https://make.fun/badge/diff-speed-01-run-20261126/elpablo61/makefun-diff-speed/reward.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)

A faster drop-in for make.fun's own makefun-diff 1.0.0: `solve.js` returns
exactly makefun-diff's patch for every `{ old, new }`, and `main.ts` answers
every case in `/input/cases.json` with it, writing `/output/answers.json`.

How it earns its speed: lines are interned to small integers once, the common
head and tail are trimmed, and the Myers search between them runs on those
integers with one plain scan per diagonal and one compact snapshot per depth
for the walk back — no object per search step, no string compare in the hot
loop. The tie-break is make.fun's own: where a deletion and an insertion reach
the same point, the deletion's path wins.

## Run

```sh
node main.ts
```

`main.ts` reads `/input/cases.json` (or `$MAKEFUN_INPUT_DIR/cases.json`) and
writes `/output/answers.json` (or `$MAKEFUN_OUTPUT_DIR/answers.json`).
No dependencies, no network, Node 22.

## License

MIT — see [LICENSE](LICENSE).
