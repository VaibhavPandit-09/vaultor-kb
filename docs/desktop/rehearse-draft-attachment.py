"""Exercise the draft attachment helper against disposable state without network access."""
import hashlib
from pathlib import Path
import runpy
import tempfile

helper = runpy.run_path(str(Path(__file__).with_name('attach-qualified-draft.py')))
with tempfile.TemporaryDirectory() as folder:
    root = Path(folder)
    expected = {}
    for name in helper['ASSETS']:
        payload = ('Disposable fixture ' + name).encode()
        (root / name).write_bytes(payload)
        expected[name] = hashlib.sha256(payload).hexdigest()
    assets = []
    state = dict(id=helper['DRAFT'], draft=True, prerelease=False, tag_name='v0.29.0',
                 target_commitish=helper['SOURCE'], upload_url=helper['UPLOAD'] + '{?name,label}', assets=assets)

    def upload(name, path):
        item = dict(name=name, digest='sha256:' + hashlib.sha256(path.read_bytes()).hexdigest())
        assets.append(item)
        return item

    def attach(enabled):
        helper['attach'](root, expected, lambda: state, upload, enabled)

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
    attach(True)
    assert len(assets) == 4
    assets[0]['digest'] = 'sha256:wrong'
    refuses('mismatching assets')
    assert len(assets) == 4
    assets.clear()
    state['target_commitish'] = 'wrong'
    refuses('target changed')
    state['target_commitish'] = helper['SOURCE']
    (root / helper['INSTALLER']).write_bytes(b'wrong')
    refuses('Local digest mismatch')
    assert not assets
print('Disposable attachment checks passed')
