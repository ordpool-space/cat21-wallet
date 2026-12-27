"""Counter proofs, for a check branch only. Each patch takes one protection out: exactly the cases it names go red."""
import glob
import json
import os
import re
import subprocess
import sys

EXTENSION = 'apps/extension'
OUT = os.path.join(os.environ.get('RUNNER_TEMP', '/tmp'), 'vitest.json')
lines = []


def run(spec, only):
    """The number of cases that ran, and the names of the red ones."""
    if os.path.exists(OUT):
        os.remove(OUT)
    command = ['node_modules/.bin/vitest', 'run', spec, '--reporter=json', f'--outputFile={OUT}']
    subprocess.run(command + (['-t', only] if only else []), cwd=EXTENSION, stdout=subprocess.DEVNULL)
    with open(OUT) as file:
        cases = [case for one in json.load(file)['testResults'] for case in one['assertionResults']]
    ran = [case for case in cases if case['status'] in ('passed', 'failed')]
    return len(ran), [case for case in ran if case['status'] == 'failed']


def tell(line):
    print(line, flush=True)
    lines.append(line)


bad = 0
green = {}
for patch in sorted(glob.glob('.github/account-search/*.patch')):
    name = os.path.basename(patch)
    with open(patch) as file:
        head = dict(line.split(': ', 1) for line in file.read().split('\n\n', 1)[0].replace('only: \n', 'only: -\n').splitlines())
    spec, only = head['spec'], '' if head['only'] == '-' else head['only']
    if (spec, only) not in green:
        green[(spec, only)] = run(spec, only)
        ran, reds = green[(spec, only)]
        tell(f'{"base green" if ran and not reds else "BASE RED"}: {ran} cases of {spec} {only}')
        bad += not ran or bool(reds)
    subprocess.run(['git', 'apply', patch], check=True)
    ran, reds = run(spec, only)
    subprocess.run(['git', 'apply', '-R', patch], check=True)
    names = [case['fullName'] for case in reds]
    is_as_named = (
        ran == green[(spec, only)][0]
        and len(names) == int(head['count'])
        and all(re.search(head['red'], one) for one in names)
    )
    bad += not is_as_named
    tell(f'{"red as named" if is_as_named else "NOT AS NAMED"}: {name}, {len(names)} of {ran} red')
    for case in reds:
        message = (case['failureMessages'] or [''])[0].splitlines()[0][:200]
        print(f'    {case["fullName"]}\n        {message}', flush=True)

if 'GITHUB_STEP_SUMMARY' in os.environ:
    with open(os.environ['GITHUB_STEP_SUMMARY'], 'a') as summary:
        summary.writelines(f'- {line}\n' for line in lines)
sys.exit(bool(bad))
