"""Build a platform-neutral runtime archive from the locked pnpm dependency graph."""
from collections import defaultdict
from hashlib import sha256
from pathlib import Path
import json
import os
from zipfile import ZipFile, ZIP_DEFLATED

ROOT = Path(__file__).resolve().parents[1]
os.chdir(ROOT)
ASSETS = ROOT / '.generated/assets'
ASSETS.mkdir(exist_ok=True, parents=True)
SERVER = ROOT / 'apps/server'
versions = defaultdict(set)
edges = {}

def read_dependencies(directory):
    if directory in edges:
        return
    pkg = json.loads((directory / 'package.json').read_text(encoding='utf8'))
    deps = edges[directory] = {}
    optional = pkg.get('optionalDependencies', {})
    for name in {**pkg.get('dependencies', {}), **optional}:
        if name == '@moa/shared' or (name.startswith('@img/sharp-') and name != '@img/sharp-wasm32'):
            continue
        for ancestor in [directory, *directory.parents]:
            resolved = ancestor / 'node_modules' / name
            if (resolved / 'package.json').exists():
                deps[name] = resolved.resolve()
                versions[name].add(deps[name])
                read_dependencies(deps[name])
                break
            if ancestor == ROOT:
                break
        else:
            if name not in optional:
                raise RuntimeError(f'Missing dependency {name} in {directory}')

read_dependencies(SERVER)
assert versions['@img/sharp-wasm32'], 'Install with supportedArchitectures.cpu including wasm32'
with ZipFile(ASSETS / 'runtime.zip', 'w', ZIP_DEFLATED, compresslevel=6) as out:
    def tree(folder, prefix, package=False):
        folder = Path(folder)
        if not folder.is_dir():
            raise FileNotFoundError(folder)
        for base, dirs, files in os.walk(folder):
            # Some upstream packages ship IDE settings, git hooks and examples.
            # Only prune dependency metadata, never the app's web assets.
            dirs[:] = sorted(x for x in dirs if x != 'node_modules' and
                             (not package or (not x.startswith('.') and x not in
                              {'test','tests','__tests__','benchmark','benchmarks','example','examples'})))
            for name in sorted(files):
                if package and name.startswith('.'):
                    continue
                if name.endswith(('.map','.node','.exe','.ts','.mts','.cts')) or name in ('.DS_Store','Thumbs.db'):
                    continue
                file = Path(base) / name
                if not file.is_symlink():
                    out.write(file, prefix + '/' + file.relative_to(folder).as_posix())

    # Hoist only unique versions. Install conflicting versions directly under
    # their consumer so package resolution is identical without Windows links.
    def modules(parent, dest):
        for name, dep in edges[parent].items():
            if len(versions[name]) == 1:
                continue
            target = dest + '/node_modules/' + name
            tree(dep, target, True)
            modules(dep, target)
    for name, paths in sorted(versions.items()):
        if len(paths) == 1:
            dep, = paths
            tree(dep, 'node_modules/' + name, True)
            modules(dep, 'node_modules/' + name)
    modules(SERVER, 'apps/server')
    out.writestr('apps/server/package.json', '{"type":"module"}')
    out.writestr('node_modules/@moa/shared/package.json', '{"type":"module","main":"index.js"}')
    tree('.generated/shared', 'node_modules/@moa/shared')
    tree('apps/server/dist', 'apps/server/dist')
    tree('apps/web/dist', 'web')
    tree('.generated/shorts/runtime', 'shorts')
    for manifest in sorted(Path('plugins').glob('*/manifest.json')):
        if manifest.parent.name == 'template':
            continue
        out.write(manifest)
        out.write(manifest.with_name('plugin.js'))
    for name in ['LICENSE','NOTICE','THIRD_PARTY_NOTICES.md','docs/THIRD-PARTY-SOURCES.md']:
        out.write(name, 'web/licenses/' + name)
    tree('LICENSES', 'web/licenses/LICENSES')
    # Android uses the portable build, whose bundled libraries differ from the
    # Linux packages listed in the upstream application's notices.
    sharp_wasm, = versions['@img/sharp-wasm32']
    for name in ('LICENSE', 'README.md', 'versions.json'):
        out.write(sharp_wasm / name, 'web/licenses/sharp-wasm32/' + name)
    for component in ['native', 'media', 'archives', 'shorts']:
        folder = Path('.generated') / component / 'licenses'
        if folder.is_dir():
            tree(folder, 'web/licenses/' + component)
    for license in Path('app/build/generated/apk').glob('*-LICENSE'):
        out.write(license, 'web/licenses/android/' + license.name + '.txt')
    # Keep the exact public file list outside the web root. Avoid scanning and
    # registering hundreds of separate routes on every Android process start.
    web_files = sorted(p[4:] for p in out.namelist() if p.startswith('web/'))
    out.writestr('web-files.json', json.dumps(web_files, separators=(',', ':')))
    assert 'apps/server/dist/android.js' in out.namelist()
    assert 'apps/server/dist/index.js' not in out.namelist()
    assert not any(p.endswith(('.p12','.jks','.keystore','.dpapi','.apk','.env')) for p in out.namelist())
    assert 'web/index.html' in out.namelist()
    assert len(out.namelist()) == len(set(out.namelist()))
    print(len(out.namelist()), 'runtime files')
(ASSETS / 'revision.txt').write_text(sha256((ASSETS / 'runtime.zip').read_bytes()).hexdigest(), encoding='ascii')

# Detect incomplete unpacking or damaged shared source dependencies on launch.
# Check only the entry points and small dependency set needed to start a guest.
with ZipFile(ASSETS / 'runtime.zip') as runtime:
    assert runtime.read('shorts/start.py') == Path('tools/shorts-start.py').read_bytes(), 'Rebuild tools/shorts.py'
    required = {
        'apps/server/dist/android.js', 'web/index.html', 'web-files.json',
        'shorts/start.py', 'apps/server/dist/shorts/extractor-worker.py',
        'node_modules/linkedom/package.json', 'node_modules/linkedom/cjs/index.js', 'node_modules/linkedom/worker.js',
        'apps/server/dist/sources/extensions/vendor/helper.mjs',
        'node_modules/@jitl/quickjs-wasmfile-release-sync/dist/emscripten-module.wasm',
        'node_modules/quickjs-emscripten-core/dist/index.mjs',
    }
    required.update(p for p in runtime.namelist() if p.startswith((
        'node_modules/quickjs-emscripten-core/', 'node_modules/@jitl/quickjs-wasmfile-release-sync/',
        'apps/server/dist/sources/extensions/',
    )) and p.endswith(('.mjs', '.js', '.wasm', 'package.json')))
    checksums = {p: sha256(runtime.read(p)).hexdigest() for p in sorted(required)}
    (ASSETS / 'runtime-checks.json').write_text(json.dumps(checksums), encoding='utf8')
