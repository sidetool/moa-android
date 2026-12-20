"""Load CPython's native modules from Android's extracted APK libraries."""
import importlib.util
import os
import sys

# Embedded Android builds may install Logcat streams. The parent owns two
# separate pipes and expects JSON on stdout, even with such builds.
sys.stdin, sys.stdout, sys.stderr = sys.__stdin__, sys.__stdout__, sys.__stderr__
native = os.path.dirname(sys.executable) or os.environ['LD_LIBRARY_PATH']


class AndroidModules:
    @staticmethod
    def find_spec(fullname, path=None, target=None):
        if path is None and fullname.isidentifier():
            filename = os.path.join(native, f'libmoapy_{fullname}.so')
            if os.path.isfile(filename):
                return importlib.util.spec_from_file_location(fullname, filename)
        return None


sys.meta_path.append(AndroidModules)
root = os.path.dirname(os.path.abspath(__file__))
os.environ['SSL_CERT_FILE'] = os.path.join(root, 'cacert.pem')
sys.path.insert(0, os.path.join(root, 'yt-dlp.zip'))

if sys.argv[1:2] == ['--moa-worker']:
    # This APK uses its own verified zipapp and CPython. Never accept a script,
    # binary or import path from the worker arguments or the input pipe.
    import runpy
    script = os.path.join(os.path.dirname(root), 'apps', 'server', 'dist', 'shorts', 'extractor-worker.py')
    worker = runpy.run_path(script)
    sys.exit(worker['serve'](sys.argv[2:], android=True))

import yt_dlp

yt_dlp.main()
