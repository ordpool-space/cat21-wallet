"""Counter proofs, for a check branch only. Each patch takes one protection out: exactly the cases it names go red."""
import glob
import json
import os
import subprocess
import sys

OUT = os.path.join(os.environ.get('RUNNER_TEMP', '/tmp'), 'vitest.json')
lines = []


def run(folder, specs, only):
    """The number of cases that ran, and the red ones. A file that does not load is no result."""
    if os.path.exists(OUT):
        os.remove(OUT)
    command = ['node_modules/.bin/vitest', 'run', *specs.split(), '--reporter=json', f'--outputFile={OUT}']
    subprocess.run(command + (['-t', only] if only else []), cwd=folder, stdout=subprocess.DEVNULL)
    with open(OUT) as file:
        files = json.load(file)['testResults']
    cases = [case for one in files for case in one['assertionResults']]
    for one in files:
        if one['status'] == 'failed' and not any(case['status'] == 'failed' for case in one['assertionResults']):
            sys.exit(f'{one["name"]} did not run: {one.get("message")}')
    if len(files) != len(specs.split()):
        sys.exit(f'{len(files)} files ran instead of: {specs}')
    ran = [case for case in cases if case['status'] in ('passed', 'failed')]
    return len(ran), [case for case in ran if case['status'] == 'failed']


def tell(line):
    print(line, flush=True)
    lines.append(line)


bad = 0
green = {}
patches = sorted(glob.glob('.github/my-cats/*.patch'))
bad += not patches
for patch in patches:
    name = os.path.basename(patch)
    with open(patch) as file:
        head = [line.split(': ', 1) for line in file.read().split('\n\n', 1)[0].splitlines()]
    folder = next(value for key, value in head if key == 'folder')
    specs = next(value for key, value in head if key == 'specs')
    only = next((value for key, value in head if key == 'only'), '')
    named = [value for key, value in head if key == 'red']
    if (folder, specs, only) not in green:
        green[(folder, specs, only)] = run(folder, specs, only)
        ran, reds = green[(folder, specs, only)]
        tell(f'{"base green" if ran and not reds else "BASE RED"}: {ran} cases of {specs} {only}')
        bad += not ran or bool(reds)
    subprocess.run(['git', 'apply', patch], check=True)
    ran, reds = run(folder, specs, only)
    subprocess.run(['git', 'apply', '-R', patch], check=True)
    names = [case['fullName'] for case in reds]
    is_as_named = (
        ran == green[(folder, specs, only)][0]
        and len(names) == len(named)
        and all(sum(name.endswith(one) for name in names) == 1 for one in named)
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
