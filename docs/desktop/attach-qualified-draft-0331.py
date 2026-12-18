"""Attach only same-runner qualified bytes to an explicitly approved draft."""
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import build_opener, HTTPRedirectHandler, Request

REPO = 'VaibhavPandit-09/vaultor-kb'
VERSION = '0.33.1'
DRAFT = 487839647
SOURCE = 'c7e14022b1ece7cdc106fe2e20529b09596f218e'
NOTES = '7ca456d2d00a64837d06181229bb2ae66dc0a938034065e97f6ecb4f7de4397b'
INSTALLER = f'Vaultor-Next-{VERSION}-windows-x64-setup.exe'
ASSETS = {INSTALLER, INSTALLER + '.sig', 'SHA256SUMS', 'verification-manifest.json'}


def upload_url(draft):
    return f'https://uploads.github.com/repos/{REPO}/releases/{draft}/assets'


def require(ok, message):
    if not ok:
        raise ValueError(message)

def read_draft(draft):
    master = json.loads(subprocess.check_output(['gh', 'api', f'repos/{REPO}/git/ref/heads/master']))
    require(master['object']['sha'] == 'bbd8554973bf150c2b83c665168e09cd4a3e665e', 'Approved master changed')
    latest = json.loads(subprocess.check_output(['gh', 'api', f'repos/{REPO}/releases/latest']))
    require(latest['id'] == 487654574 and latest['tag_name'] == 'v0.33.0'
            and latest['target_commitish'] == '582380141e415ab70938375d702f3c923ee0a292'
            and latest['draft'] is False and latest['prerelease'] is False,
            'Approved public baseline changed')
    feed = [asset for asset in latest['assets'] if asset['name'] == 'vaultor-next-windows-update.json']
    require(len(feed) == 1 and feed[0]['digest'] ==
            'sha256:73f36eab9b74bddd5381bb878bf7921d842a48ca3ae352ffc6f4aea9ba024df9',
            'Approved public feed changed')
    tag = f'refs/tags/v{VERSION}'
    matches = json.loads(subprocess.check_output(['gh', 'api', f'repos/{REPO}/git/matching-refs/tags/v{VERSION}']))
    require(all(ref['ref'] != tag for ref in matches), 'Candidate tag already exists')
    return json.loads(subprocess.check_output(['gh', 'api', f'repos/{REPO}/releases/{draft}']))


def validate_draft(draft, state):
    require(draft == DRAFT and state['id'] == draft and state['draft'] is True and state['prerelease'] is False
            and state['tag_name'] == f'v{VERSION}' and state['target_commitish'] == SOURCE
            and state['upload_url'] == upload_url(draft) + '{?name,label}', 'Draft identity or target changed')
    body = state['body']
    require(isinstance(body, str) and hashlib.sha256(body.encode('utf-8')).hexdigest() == NOTES,
            'Draft release body does not match the canonical notes')

def send_asset(draft, name, path):
    class NoRedirect(HTTPRedirectHandler):
        def redirect_request(self, *args, **kwargs):
            return None

    request = Request(upload_url(draft) + '?' + urlencode({'name': name}), data=path.read_bytes(),
                      method='POST', headers={
                          'Authorization': 'Bearer ' + os.environ['GH_TOKEN'],
                          'Accept': 'application/vnd.github+json',
                          'Content-Type': 'application/octet-stream',
                      })
    try:
        with build_opener(NoRedirect()).open(request, timeout=120) as result:
            require(result.status == 201, 'Unexpected upload status')
            return json.load(result)
    except HTTPError as error:
        raise ValueError(f'GitHub draft asset upload returned HTTP {error.code}') from None

def attach(draft, directory, expected, read=read_draft, send=send_asset, enabled=False):
    require(set(expected) == ASSETS and all(re.fullmatch('[0-9a-f]{64}', v) for v in expected.values()),
            'Invalid independently verified digest manifest')
    sizes = {}
    for name, digest in expected.items():
        path = directory / name
        require(path.is_file() and not path.is_symlink(), 'Missing or invalid local asset')
        sizes[name] = path.stat().st_size
        with path.open('rb') as stream:
            require(hashlib.file_digest(stream, 'sha256').hexdigest() == digest, 'Local digest mismatch')

    def current():
        state = read(draft)
        validate_draft(draft, state)
        assets = {item['name']: (item['digest'], item['size']) for item in state['assets']}
        require(len(assets) == len(state['assets']) and
                all(name in expected and receipt == ('sha256:' + expected[name], sizes[name])
                    for name, receipt in assets.items()), 'Draft contains unexpected or mismatching assets')
        return assets

    assets = current()
    if not enabled:
        return
    require(not assets, 'Draft is no longer empty at attachment')
    for name in sorted(ASSETS):
        response = send(draft, name, directory / name)
        require(response['name'] == name and response['digest'] == 'sha256:' + expected[name]
                and response['size'] == sizes[name],
                'Upload response differs from qualified bytes')
        assets = current()
        require(name in assets, 'Uploaded file absent on readback')
    require(set(assets) == ASSETS, 'Incomplete draft asset set')

if __name__ == '__main__':
    args = sys.argv[1:]
    require(len(args) >= 2 and re.fullmatch('[1-9][0-9]*', args[0]), 'An approved numeric draft ID is required')
    draft = int(args[0])
    if args[1:] == ['--check-empty']:
        state = read_draft(draft)
        validate_draft(draft, state)
        require(state['assets'] == [], 'Fresh qualification requires an empty draft')
    else:
        require(len(args) == 4 and args[3] == '--attach', 'Invalid invocation')
        attach(draft, Path(args[1]), json.loads(Path(args[2]).read_text()), enabled=True)
