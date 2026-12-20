"""Package Android CPython and the signed yt-dlp zipapp for the worker and CLI."""
from hashlib import sha256
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import subprocess
import tarfile
from zipfile import ZipFile, ZipInfo

TOOLS = Path(__file__).resolve().parent
GENERATED = TOOLS.parent / '.generated'
WORK = GENERATED / 'shorts'
RUNTIME = WORK / 'runtime'
NOTICES = WORK / 'licenses'
LLVM = Path(os.environ['ANDROID_HOME']) / 'ndk/28.2.13676358/toolchains/llvm/prebuilt/windows-x86_64/bin'
PYTHON = '3.14.11'
ABIS = {
    'arm64-v8a': ('aarch64', '7d4ee7897a964d7045a4f0938d19491583a5e747165d69ad25dfa038189e8ab4'),
    'x86_64': ('x86_64', '01b813a6500a0408a5294883dec293ccd8aff1c8a906e4701aa097176c4b0cd0'),
}
YT_DLP = '2026.12.12'
RELEASE = f'https://github.com/yt-dlp/yt-dlp/releases/download/{YT_DLP}'
REPOSITORY = 'https://raw.githubusercontent.com/yt-dlp/yt-dlp/86991dfea6bcfd83eb25c29579026f60460aed13'
SIGNER = 'AC0CBBE6848D6A873464AF4E57CF65933B5A7581'
CERTIFI = ('https://files.pythonhosted.org/packages/6d/39/5eec3296860b94ac20bb8ed807725b88f6adfab3f343df592afd975f5f86/'
           'certifi-2026.11.20-py3-none-any.whl')


def download(url, digest):
    name = WORK / url.rsplit('/', 1)[-1]
    if name.is_file() and sha256(name.read_bytes()).hexdigest() == digest:
        return name
    part = name.with_name(name.name + '.part')
    subprocess.run(['curl.exe', '--fail', '--location', '--proto', '=https', '--silent', '--show-error',
                    '--retry', '3', '--max-filesize', '67108864', url, '-o', part], check=True)
    if sha256(part.read_bytes()).hexdigest() != digest:
        raise ValueError(f'Checksum failure for {name.name}')
    os.replace(part, name)
    return name


def prepare_extractor():
    archive = download(f'{RELEASE}/yt-dlp', '64dc23fcd1838b1c085d20b4e60c63add7d8847f93348f58f28dc91ddf9a07cf')
    sums = download(f'{RELEASE}/SHA2-256SUMS', '5c7f6f4e4a3be743b9e3bbf13f46a281e8441b8d921a4c4a55d639c0849b4949')
    download(f'{RELEASE}/SHA2-256SUMS.sig', 'eb756259fbea358bf5f61b47b812dc03c6f00e9ebc1127f46df57fbe4ba04548')
    download(f'{REPOSITORY}/public.key', '45d6b415928b5f3e228b461fa9e6d7eb56a824931c785ece00279a06c7a6d6e5')
    # Use a local keyring. Never import into the developer's key store.
    verify = ('gpg --batch --homedir . --yes --dearmor -o yt-dlp.gpg public.key && '
              'gpgv --homedir . --keyring ./yt-dlp.gpg --status-fd 1 SHA2-256SUMS.sig SHA2-256SUMS')
    status = subprocess.check_output(['wsl.exe', '-d', 'Ubuntu', '--exec', 'bash', '-c', verify], cwd=WORK)
    if not any(SIGNER.encode() in line.split() for line in status.splitlines() if b'[GNUPG:] VALIDSIG ' in line):
        raise ValueError('Unexpected yt-dlp signing key')
    expected = [row.split()[0] for row in sums.read_text().splitlines()
                if row.strip() and row.split()[-1].lstrip('*') == 'yt-dlp']
    if expected != [sha256(archive.read_bytes()).hexdigest()]:
        raise ValueError('The signed checksum does not match yt-dlp')
    with ZipFile(archive) as z:
        if 'yt_dlp/__init__.py' not in z.namelist() or not any(n.endswith('.js') for n in z.namelist()):
            raise ValueError('Expected a zipapp with bundled EJS')
    shutil.copyfile(archive, RUNTIME / 'yt-dlp.zip')
    shutil.copyfile(TOOLS / 'shorts-start.py', RUNTIME / 'start.py')
    for name in ('LICENSE', 'THIRD_PARTY_LICENSES.txt'):
        notice = NOTICES / ('yt-dlp-' + Path(name).stem + '.txt')
        source = WORK / f'{YT_DLP}-{name}'
        if not source.is_file():
            part = source.with_name(source.name + '.part')
            subprocess.run(['curl.exe', '--fail', '--location', '--proto', '=https', '--silent', '--show-error',
                            '--retry', '3', '--max-filesize', '1048576', f'{REPOSITORY}/{name}', '-o', part], check=True)
            os.replace(part, source)
        shutil.copyfile(source, notice)
    with ZipFile(download(CERTIFI, '7422df25243767b9877031a2248cb14d09ddac9beee846f4cef3d5c9191d488f')) as wheel:
        (RUNTIME / 'cacert.pem').write_bytes(wheel.read('certifi/cacert.pem'))
        (NOTICES / 'certifi.txt').write_bytes(wheel.read(next(n for n in wheel.namelist() if n.endswith('/LICENSE'))))


def validate_elf(files, arch):
    output = subprocess.check_output([LLVM / 'llvm-readelf.exe', '-hld', *files], text=True)
    machine = 'AArch64' if arch == 'aarch64' else 'Advanced Micro Devices X86-64'
    if len(re.findall(r'^\s*Machine:\s*' + machine + r'\s*$', output, re.M)) != len(files):
        raise ValueError(f'Unexpected machine for {arch}')
    loads = [line for line in output.splitlines() if line.strip().startswith('LOAD ')]
    if len(loads) < len(files) or any(int(line.split()[-1], 16) < 16384 for line in loads):
        raise ValueError(f'Unaligned LOAD segment for {arch}')
    if 'Requesting program interpreter: /system/bin/linker64' not in output or not re.search('FLAGS_1.*PIE', output):
        raise ValueError('Expected an Android PIE launcher')
    needed = set(re.findall(r'\(NEEDED\).*?\[(.*?)\]', output))
    platform = {'libc.so', 'libdl.so', 'libm.so', 'libz.so', 'liblog.so', 'libandroid.so'}
    missing = needed - platform - {file.name for file in files}
    if missing:
        raise ValueError(f'Unpackaged dependencies in {arch}: {sorted(missing)}')


def prepare_python(abi, arch, digest, stdlib):
    name = f'python-{PYTHON}-{arch}-linux-android.tar.gz'
    archive = download(f'https://www.python.org/ftp/python/{PYTHON}/{name}', digest)
    dest = WORK / 'bin' / abi
    dest.mkdir(parents=True, exist_ok=True)
    libs = {}
    # Never extract arbitrary archive paths or package a Python binary under app data.
    with tarfile.open(archive, 'r:gz') as tar:
        for member in tar:
            if not member.isfile():
                continue
            parts = PurePosixPath(member.name).parts
            if '..' in parts or not parts:
                raise ValueError(member.name)
            file = parts[-1]
            if file.lower().startswith(('license', 'copying', 'notice')) or 'licenses' in parts:
                data = tar.extractfile(member).read()
                (NOTICES / ('python-' + '-'.join(parts[-3:]) + '.txt')).write_bytes(data)
            if 'prefix' not in parts:
                continue
            rel = parts[parts.index('prefix') + 1:]
            if len(rel) == 2 and rel[0] == 'lib' and (file == 'libpython3.14.so' or file.endswith('_python.so')):
                libs[file] = tar.extractfile(member).read()
            elif rel[:3] == ('lib', 'python3.14', 'lib-dynload') and file.endswith('.so'):
                module = file.split('.')[0]
                if not module.isidentifier():
                    raise ValueError(file)
                libs[f'libmoapy_{module}.so'] = tar.extractfile(member).read()
            elif rel[:2] == ('lib', 'python3.14') and file.endswith('.py'):
                if set(rel[2:]) & {'test', 'tests', 'idlelib', 'tkinter', 'turtledemo', 'ensurepip', 'venv', 'site-packages'}:
                    continue
                target = '/'.join(rel[2:])
                data = tar.extractfile(member).read()
                if target in stdlib and stdlib[target] != data:
                    raise ValueError(f'Unexpected ABI-specific Python source: {target}')
                stdlib[target] = data
    if not {'libpython3.14.so', 'libmoapy__ssl.so', 'libmoapy__posixsubprocess.so', 'libmoapy_resource.so'} <= libs.keys():
        raise ValueError(f'Incomplete Android CPython package for {abi}')
    for filename, data in libs.items():
        (dest / filename).write_bytes(data)
    subprocess.run([LLVM / 'llvm-strip.exe', '--strip-debug', *(dest / name for name in libs)], check=True)
    launcher = dest / 'libmoaytdlp.so'
    subprocess.run([LLVM / 'clang.exe', f'--target={arch}-linux-android29', '-O2', '-fPIE', '-pie', '-s',
                    '-Wl,-z,max-page-size=16384', '-Wl,-rpath,$ORIGIN', TOOLS / 'shorts.c',
                    '-L', dest, '-lpython3.14', '-o', launcher], check=True)
    files = [launcher, *(dest / f for f in libs)]
    validate_elf(files, arch)
    print(f'{abi}: {len(files)} native files, {sum(f.stat().st_size for f in files)} bytes')
    return files


def main():
    RUNTIME.mkdir(parents=True, exist_ok=True)
    NOTICES.mkdir(parents=True, exist_ok=True)
    prepare_extractor()
    stdlib, native = {}, {}
    for abi, (arch, digest) in ABIS.items():
        native[abi] = prepare_python(abi, arch, digest, stdlib)
    if not {'os.py', 'encodings/__init__.py', 'ssl.py', 'subprocess.py'} <= stdlib.keys():
        raise ValueError('Missing required Python standard library modules')
    # CPython imports encodings before the APK extension finder can load zlib.
    # Store the inner entries verbatim and let runtime.zip compress them once.
    (RUNTIME / 'lib').mkdir(exist_ok=True)
    with ZipFile(RUNTIME / 'lib/python314.zip', 'w') as z:
        for name, data in sorted(stdlib.items()):
            z.writestr(ZipInfo(name), data)
    for abi, files in native.items():
        dest = GENERATED / 'jniLibs' / abi
        dest.mkdir(parents=True, exist_ok=True)
        for file in files:
            shutil.copyfile(file, dest / file.name)
    print('Prepared signed yt-dlp and Android CPython')


if __name__ == '__main__':
    main()
