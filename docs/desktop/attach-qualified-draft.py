"""Dormant Actions last-job helper. Inputs must come from private qualified retention."""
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
DRAFT = 471839172
SOURCE = '38b81e5fee668e707f2dc9dfef524b67410724f3'
INSTALLER = 'Vaultor-Next-0.29.0-windows-x64-setup.exe'
ASSETS = {INSTALLER, INSTALLER + '.sig', 'SHA256SUMS', 'verification-manifest.json'}
UPLOAD = f'https://uploads.github.com/repos/{REPO}/releases/{DRAFT}/assets'

def require(ok, message):
    if not ok:
        raise ValueError(message)

def read_draft():
    return json.loads(subprocess.check_output(['gh', 'api', f'repos/{REPO}/releases/{DRAFT}']))

def send_asset(name, path):
    class NoRedirect(HTTPRedirectHandler):
        def redirect_request(self, *args, **kwargs):
            return None

    request = Request(UPLOAD + '?' + urlencode({'name': name}), data=path.read_bytes(),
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

def attach(directory, expected, read=read_draft, send=send_asset, enabled=False):
    require(set(expected) == ASSETS and all(re.fullmatch('[0-9a-f]{64}', v) for v in expected.values()),
            'Invalid independently verified digest manifest')
    for name, digest in expected.items():
        path = directory / name
        require(path.is_file() and not path.is_symlink(), 'Missing or invalid local asset')
        with path.open('rb') as stream:
            require(hashlib.file_digest(stream, 'sha256').hexdigest() == digest, 'Local digest mismatch')

    def current():
        state = read()
        require(state['id'] == DRAFT and state['draft'] is True and state['prerelease'] is False
                and state['tag_name'] == 'v0.29.0' and state['target_commitish'] == SOURCE
                and state['upload_url'] == UPLOAD + '{?name,label}', 'Draft identity or target changed')
        assets = {item['name']: item['digest'] for item in state['assets']}
        require(len(assets) == len(state['assets']) and
                all(name in expected and digest == 'sha256:' + expected[name] for name, digest in assets.items()),
                'Draft contains unexpected or mismatching assets')
        return assets

    assets = current()
    if not enabled:
        return
    for name in sorted(ASSETS):
        if name in assets:
            continue
        response = send(name, directory / name)
        require(response['name'] == name and response['digest'] == 'sha256:' + expected[name],
                'Upload response differs from qualified bytes')
        assets = current()
        require(name in assets, 'Uploaded file absent on readback')
    require(set(assets) == ASSETS, 'Incomplete draft asset set')

if __name__ == '__main__':
    require(len(sys.argv) in (3, 4) and (len(sys.argv) == 3 or sys.argv[3] == '--attach'), 'Invalid invocation')
    attach(Path(sys.argv[1]), json.loads(Path(sys.argv[2]).read_text()), enabled=len(sys.argv) == 4)
