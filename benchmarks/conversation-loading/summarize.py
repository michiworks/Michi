#!/usr/bin/env python3
"""Summarize ui-bench batches: median / p95 over all opens, batch-median range.
usage: summarize.py <results/label> <variant>..."""
import json, os, statistics, sys

def pct(xs, p):
    xs = sorted(xs)
    if not xs: return None
    k = (len(xs) - 1) * p
    lo, hi = int(k), min(int(k) + 1, len(xs) - 1)
    return xs[lo] + (xs[hi] - xs[lo]) * (k - lo)

def row(name, per_batch):
    allv = [v for b in per_batch for v in b if v is not None]
    meds = [statistics.median([v for v in b if v is not None]) for b in per_batch if any(v is not None for v in b)]
    if not allv: return f'{name:28s} n=0'
    median = statistics.median(meds)
    spread = (max(meds) - min(meds)) / median * 100 if len(meds) > 1 and median else 0
    p95 = f'{pct(allv, .95):7.0f}' if len(allv) >= 20 else '      –'
    return f'{name:28s} n={len(allv):3d} median={statistics.median(allv):7.0f} p95={p95}  batch medians {min(meds):.0f}–{max(meds):.0f} ({spread:.1f}%)'

root, variants = sys.argv[1], sys.argv[2:]
for v in variants:
    files = sorted(f for f in os.listdir(root) if f.startswith(v + '-') and f[len(v) + 1:-5].isdigit())
    runs = [json.load(open(os.path.join(root, f))) for f in files]
    print(f'== {v} ({len(runs)} batches)')
    print(row('first open (ms)', [[r['first']['ms']] for r in runs]))
    print(row('first open bytes (MB)', [[r['first']['bytes'] / 1e6] for r in runs]))
    print(row('switch big (ms)', [[x['ms'] for x in r['switchBig']] for r in runs]))
    print(row('switch big long tasks (ms)', [[x['longTaskMs'] for x in r['switchBig']] for r in runs]))
    print(row('switch control (ms)', [[x['ms'] for x in r['switchControl']] for r in runs]))
    print(row('reload→open big (ms)', [[r['reload']['open']['ms']] for r in runs]))
    print(row('reload big reads', [[r['reload']['bigReadsSinceReload']] for r in runs]))
    print(row('reload big bytes (MB)', [[r['reload']['bigBytesSinceReload'] / 1e6] for r in runs]))
    print(row('reload shell (ms)', [[r['reload']['shellMs']] for r in runs]))
    budget = sum(any('exceeded budget' in c for c in r['console']) for r in runs)
    print(f'{"eager budget exceeded":28s} {budget}/{len(runs)} batches')
    timeouts = sum(x.get('timeout', False) for r in runs for x in [r['first'], *r['switchBig'], *r['switchControl'], r['reload']['open']])
    print(f'{"timeouts":28s} {timeouts}')
