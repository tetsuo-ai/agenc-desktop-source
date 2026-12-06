I ran the hard set again. **AgenC Core passed 27 of 30 tasks**, the log is on the [benchmark page](https://agenc.ag/bench) and the runner lives in [run.mjs](scripts/bench/run.mjs), started by `scripts/bench/run.mjs` with `BENCH_TRIALS=2`.

## What changed

- **Token use** fell by about a third.
  - Cached input is counted once per turn.
  - Tool output past 64 KB is trimmed.
    1. Then summarised.
- Wall time follows the slowest task.

1. Pick the set.
2. Run each agent twice.
   1. Keep the faster run.
3. Compare the totals.

| Agent | Model | Tasks | Tokens | Wall time | Cost | Share | Note |
|---|:---|---|---|---|---:|---|---|
| AgenC Core | gpt 6 astra | 30 | 106,963,429 | 1h 33m 03s | $0.62 | 41% | fastest |
| Pi | gpt 6 astra | 30 | 141,207,118 | 2h 04m 51s | $0.91 | n/a | - |
| OpenCode | gpt 6 astra | **30** | 158,330,902 | 2h 17m 26s | $1.07 | 33.5% | 2026-11-18 |

```bash
BENCH_TRIALS=2 node scripts/bench/run.mjs --set hard-30
```

> Numbers from one machine.

---

### Done
