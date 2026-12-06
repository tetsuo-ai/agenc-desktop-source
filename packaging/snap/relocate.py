"""Relocate verified native binaries for a classic core24 snap.

Do not weaken runtime verification: check the input digests, change ELF loader
paths only, and bind Core/Whisper manifests to the resulting packaged bytes.
The snap's store assertion covers the final payload, including this record.
"""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import struct
import shutil
import tempfile
import sys


def digest(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def check_entries(root, entries):
    for entry in entries:
        path = root / entry['path']
        if (path.is_symlink() or not path.is_file() or
                path.stat().st_size != entry['bytes'] or digest(path) != entry['sha256']):
            raise ValueError(f'Input integrity mismatch: {path}')


def save(path, value):
    with tempfile.NamedTemporaryFile(mode='w', dir=path.parent, delete=False) as stream:
        stream.write(json.dumps(value, indent=2) + '\n')
        temporary = Path(stream.name)
    temporary.chmod(0o644)
    temporary.replace(path)


def detach(path):
    # Craft Parts can hardlink prime files to its stage/install cache.
    # ELF changes must affect only this final package, never verified inputs.
    if path.stat().st_nlink > 1:
        with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as stream:
            temporary = Path(stream.name)
        shutil.copy2(path, temporary)
        temporary.replace(path)


def dynamic_amd64(path):
    with path.open('rb') as stream:
        header = stream.read(64)
        if len(header) != 64 or header[:6] != b'\x7fELF\x02\x01':
            return False
        if struct.unpack_from('<H', header, 18)[0] != 62:
            return False
        offset = struct.unpack_from('<Q', header, 32)[0]
        size, count = struct.unpack_from('<HH', header, 54)
        if size < 4 or count > 4096:
            return False
        for index in range(count):
            stream.seek(offset + index * size)
            if stream.read(4) == b'\x02\x00\x00\x00':
                return True
    return False


def relocate(prime):
    app = prime / 'app'
    core = app / 'resources/agenc-core'
    whisper = app / 'resources/agenc-whisper'
    core_manifest_path = core / 'runtime-manifest.json'
    whisper_manifest_path = whisper / 'engine-manifest.json'
    core_manifest = json.loads(core_manifest_path.read_text())
    whisper_manifest = json.loads(whisper_manifest_path.read_text())
    check_entries(core, core_manifest['integrity'])
    check_entries(whisper, whisper_manifest['files'])
    identity_path = core / 'node_modules/.agenc-node/identity.json'
    identity = json.loads(identity_path.read_text())
    node_root = identity_path.parent
    for name in ['executable', 'libatomic']:
        if (digest(node_root / identity[name]) != identity[name + 'Sha256'] or
                (node_root / identity[name]).stat().st_size != identity[name + 'Bytes']):
            raise ValueError(f'Node input integrity mismatch: {name}')

    changes = []
    base = '/snap/core24/current'
    for path in sorted(prime.rglob('*')):
        if not path.is_file() or path.is_symlink():
            continue
        # Vendored tools include static and foreign-architecture binaries.
        # They have no native dynamic-loader paths to relocate on amd64.
        if not dynamic_amd64(path):
            continue
        before = digest(path)
        detach(path)
        old_rpath = subprocess.check_output(['patchelf', '--print-rpath', str(path)], text=True).strip()
        rpath = ':'.join(filter(None, [
            '$ORIGIN', old_rpath,
            '$ORIGIN/' + os.path.relpath(prime / 'usr/lib/x86_64-linux-gnu', path.parent),
            '$ORIGIN/' + os.path.relpath(prime / 'lib/x86_64-linux-gnu', path.parent),
            base + '/lib/x86_64-linux-gnu', base + '/usr/lib/x86_64-linux-gnu',
        ]))
        subprocess.run(['patchelf', '--force-rpath', '--set-rpath', rpath, str(path)], check=True)
        interpreter = subprocess.run(['patchelf', '--print-interpreter', str(path)], capture_output=True)
        if interpreter.returncode == 0:
            subprocess.run(['patchelf', '--set-interpreter', base + '/lib64/ld-linux-x86-64.so.2', str(path)], check=True)
        changes.append({'path': str(path.relative_to(prime)), 'beforeSha256': before, 'afterSha256': digest(path)})

    for name in ['executable', 'libatomic']:
        path = node_root / identity[name]
        identity[name + 'Sha256'] = digest(path)
        identity[name + 'Bytes'] = path.stat().st_size
    save(identity_path, identity)
    for root, manifest, key, path in [
        (core, core_manifest, 'integrity', core_manifest_path),
        (whisper, whisper_manifest, 'files', whisper_manifest_path),
    ]:
        for entry in manifest[key]:
            artifact = root / entry['path']
            entry['sha256'] = digest(artifact)
            entry['bytes'] = artifact.stat().st_size
        save(path, manifest)
    save(app / 'resources/snap-relocation.json', {'schemaVersion': 1, 'base': 'core24', 'files': changes})


if __name__ == '__main__':
    relocate(Path(sys.argv[1]).resolve())
