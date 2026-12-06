import importlib.util
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('relocate', HERE / 'relocate.py')
relocator = importlib.util.module_from_spec(spec)
spec.loader.exec_module(relocator)


class SnapPackagingTest(unittest.TestCase):
    def test_launcher_preserves_host_environment_and_literal_arguments(self):
        with tempfile.TemporaryDirectory(prefix='snap with spaces ') as tmp:
            root = Path(tmp)
            (root / 'app').mkdir()
            app = root / 'app/agenc-desktop'
            app.write_text('#!/usr/bin/python3\nimport os,sys,json\nprint(json.dumps({"args":sys.argv[1:],"home":os.environ["HOME"],"path":os.environ["PATH"],"desktop":os.environ["CHROME_DESKTOP"]}))\n')
            app.chmod(0o755)
            env = {'SNAP': str(root), 'HOME': '/home/fixture user', 'PATH': '/fixture/tools:/usr/bin:/bin'}
            args = ['folder with spaces', '$(must-not-run)', '--test=value;literal']
            result = json.loads(subprocess.check_output(['/bin/sh', str(HERE / 'agenc'), *args], env=env, text=True))
            self.assertEqual(result['args'], ['--disable-setuid-sandbox', *args])
            self.assertEqual(result['home'], env['HOME'])
            self.assertEqual(result['path'], env['PATH'])
            self.assertEqual(result['desktop'], 'agenc_agenc.desktop')

    def fixture(self, root):
        core = root / 'app/resources/agenc-core'
        whisper = root / 'app/resources/agenc-whisper'
        node = core / 'node_modules/.agenc-node'
        for path in [node / 'bin', node / 'lib', whisper / 'bin', whisper / 'licenses']:
            path.mkdir(parents=True)
        for dest in [root / 'app/agenc-desktop', node / 'bin/node', whisper / 'bin/whisper-cli']:
            shutil.copyfile('/bin/true', dest)
            dest.chmod(0o755)
        shutil.copyfile('/lib/x86_64-linux-gnu/libm.so.6', node / 'lib/libatomic.so.1')
        notice = whisper / 'licenses/NOTICE'
        notice.write_text('fixture license\n')
        identity = {'executable': 'bin/node', 'libatomic': 'lib/libatomic.so.1'}
        for name in ['executable', 'libatomic']:
            path = node / identity[name]
            identity[name + 'Sha256'] = relocator.digest(path)
            identity[name + 'Bytes'] = path.stat().st_size
        relocator.save(node / 'identity.json', identity)
        def entry(base, path):
            return {'path': str(path.relative_to(base)), 'sha256': relocator.digest(path), 'bytes': path.stat().st_size}
        relocator.save(core / 'runtime-manifest.json', {'integrity': [entry(core, node / 'identity.json')]})
        relocator.save(whisper / 'engine-manifest.json', {'files': [entry(whisper, whisper / 'bin/whisper-cli'), entry(whisper, notice)]})
        return core, whisper, node

    def test_relocation_rebinds_manifests_and_uses_revision_relative_libraries(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            core, whisper, node = self.fixture(root)
            relocator.relocate(root)
            relocator.check_entries(core, json.loads((core / 'runtime-manifest.json').read_text())['integrity'])
            relocator.check_entries(whisper, json.loads((whisper / 'engine-manifest.json').read_text())['files'])
            identity = json.loads((node / 'identity.json').read_text())
            self.assertEqual(identity['executableSha256'], relocator.digest(node / 'bin/node'))
            interpreter = subprocess.check_output(['patchelf', '--print-interpreter', str(node / 'bin/node')], text=True).strip()
            self.assertEqual(interpreter, '/snap/core24/current/lib64/ld-linux-x86-64.so.2')
            rpath = subprocess.check_output(['patchelf', '--print-rpath', str(node / 'bin/node')], text=True)
            self.assertIn('$ORIGIN/', rpath)
            self.assertNotIn('/snap/agenc/current', rpath)
            self.assertEqual((whisper / 'licenses/NOTICE').read_text(), 'fixture license\n')
            record = json.loads((root / 'app/resources/snap-relocation.json').read_text())
            self.assertEqual(len(record['files']), 4)
            self.assertTrue(all(x['beforeSha256'] != x['afterSha256'] for x in record['files']))

    def test_tampered_input_is_rejected_before_any_elf_is_rewritten(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            _, whisper, _ = self.fixture(root)
            before = relocator.digest(root / 'app/agenc-desktop')
            (whisper / 'licenses/NOTICE').write_text('changed\n')
            with self.assertRaisesRegex(ValueError, 'Input integrity mismatch'):
                relocator.relocate(root)
            self.assertEqual(before, relocator.digest(root / 'app/agenc-desktop'))

    def test_craft_parts_hardlinks_cannot_modify_verified_stage_inputs(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / 'prime'
            core, whisper, node = self.fixture(root)
            stage = Path(tmp) / 'stage'
            shutil.copytree(root, stage, copy_function=os.link)
            paths = [node / 'bin/node', node / 'identity.json', core / 'runtime-manifest.json',
                     whisper / 'bin/whisper-cli', whisper / 'engine-manifest.json']
            before = {str(p.relative_to(root)): relocator.digest(p) for p in paths}
            relocator.relocate(root)
            for path, expected in before.items():
                self.assertEqual(relocator.digest(stage / path), expected, path)

    def test_foreign_architecture_elf_is_unchanged(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            self.fixture(root)
            foreign = root / 'app/foreign-tool'
            raw = bytearray(Path('/bin/true').read_bytes())
            raw[18:20] = (183).to_bytes(2, 'little')
            foreign.write_bytes(raw)
            relocator.relocate(root)
            self.assertEqual(foreign.read_bytes(), raw)


if __name__ == '__main__':
    unittest.main()
