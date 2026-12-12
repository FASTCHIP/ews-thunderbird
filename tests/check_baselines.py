#!/usr/bin/env python3
"""CLI gate: verify release baselines (archives, hashes, add-on id, version)."""
import argparse
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from release_registry import BaselineError, check_all, check_fixtures, load

DEFAULT = Path(__file__).resolve().parent / 'baselines.json'


def main():
    parser = argparse.ArgumentParser(description='Check release baselines')
    parser.add_argument('--baselines', type=Path, default=DEFAULT)
    parser.add_argument('--expect-tb', default=None)
    parser.add_argument('--dist', type=Path, default=None)
    parser.add_argument('--json', action='store_true', dest='as_json')
    args = parser.parse_args()
    try:
        baselines = load(args.baselines)
    except BaselineError as error:
        print('BASELINES: %s' % error)
        return 1
    result = check_all(expect_tb=args.expect_tb, baselines=baselines, dist=args.dist)
    fixed = check_fixtures(baselines=baselines, dist=args.dist)
    problems = result['problems'] + fixed['problems']
    ok = result['ok'] and fixed['ok']
    if args.as_json:
        payload = dict(result, ok=ok, problems=problems, fixtures=len(fixed['checked']))
        print(json.dumps(payload, ensure_ascii=False))
    else:
        for problem in problems:
            print('PROBLEM: %s' % problem)
        print('RESULT: OK' if ok else 'RESULT: FAIL (%d problems)' % len(problems))
        print('checked=%d skipped=%d fixtures=%d' % (len(result['checked']), len(result['skipped']), len(fixed['checked'])))
    return 0 if ok else 1


if __name__ == '__main__':
    sys.exit(main())