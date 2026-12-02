from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED
root = Path(__file__).resolve().parents[1]
(root / 'artifacts').mkdir(exist_ok=True)
with ZipFile(root / 'artifacts/life-memory-relay.zip', 'w', ZIP_DEFLATED) as archive:
    for path in sorted((root / 'extension').glob('*')):
        if path.is_file(): archive.write(path, 'life-memory-relay/' + path.name)
print('Packaged artifacts/life-memory-relay.zip')
