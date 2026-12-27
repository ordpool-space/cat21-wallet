"""Exactly these many browser cases ran, and each is red because the lines of a row on Receive begin at different places."""
import json
import re
import sys

path, count = sys.argv[1], int(sys.argv[2])


def specs(suite):
    yield from suite.get('specs', [])
    for inner in suite.get('suites', []):
        yield from specs(inner)


with open(path) as file:
    report = json.load(file)
ran = [spec for suite in report['suites'] for spec in specs(suite)]
bad = len(ran) != count
for spec in ran:
    results = [result for test in spec['tests'] for result in test['results']]
    errors = [error.get('message', '') for result in results for error in result.get('errors', [])]
    text = re.sub(r'\x1b\[[0-9;]*m', '', '\n'.join(errors))
    named = not spec['ok'] and 'toEqual' in text and bool(re.search(r'^[-+ ] +"text": "CAT-21 cats"', text, re.M)) and bool(re.search(r'^\+ +"x": ', text, re.M))
    bad |= not named
    print(f'{"red as named" if named else "NOT AS NAMED"}: {spec["title"]}\n{text[:1500]}\n', flush=True)
print(f'{len(ran)} cases, {count} expected')
sys.exit(bool(bad))
