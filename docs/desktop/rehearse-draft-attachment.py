"""Exercise the draft attachment helper against disposable state without network access."""
import hashlib
from pathlib import Path
import runpy
import tempfile

helper = runpy.run_path(str(Path(__file__).with_name('attach-qualified-draft.py')))
draft = helper['DRAFT']
body = 'Disposable release notes\n'
helper['attach'].__globals__['NOTES'] = hashlib.sha256(body.encode()).hexdigest()
with tempfile.TemporaryDirectory() as folder:
    root = Path(folder)
    expected = {}
    for name in helper['ASSETS']:
        payload = ('Disposable fixture ' + name).encode()
        (root / name).write_bytes(payload)
        expected[name] = hashlib.sha256(payload).hexdigest()
    assets = []
    state = dict(id=draft, draft=True, prerelease=False, tag_name='v'+helper['VERSION'], body=body,
                 target_commitish=helper['SOURCE'], upload_url=helper['upload_url'](draft) + '{?name,label}', assets=assets)

    def upload(draft_id, name, path):
        assert draft_id == draft
        item = dict(name=name, digest='sha256:' + hashlib.sha256(path.read_bytes()).hexdigest(), size=path.stat().st_size)
        assets.append(item)
        return item

    def attach(enabled):
        helper['attach'](draft, root, expected, lambda draft_id: state, upload, enabled)

    def refuses(message):
        try:
            attach(True)
        except ValueError as error:
            if message not in str(error):
                raise
        else:
            raise AssertionError('Expected refusal: ' + message)

    attach(False)
    assert not assets
    attach(True)
    refuses("no longer empty")
    assert len(assets) == 4
    assets[0]['digest'] = 'sha256:wrong'
    refuses('mismatching assets')
    assert len(assets) == 4
    assets[0]['digest'] = 'sha256:' + expected[assets[0]['name']]
    assets[0]['size'] += 1
    refuses('mismatching assets')
    assets.clear()
    state['body'] = 'Different release notes'
    refuses('canonical notes')
    state['body'] = body
    state['id'] = 456
    refuses('identity or target changed')
    state['id'] = draft
    state['target_commitish'] = 'wrong'
    refuses('identity or target changed')
    state['target_commitish'] = helper['SOURCE']
    (root / helper['INSTALLER']).write_bytes(b'wrong')
    refuses('Local digest mismatch')
    assert not assets
print('Disposable attachment checks passed')
