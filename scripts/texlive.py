"""Assemble the offline pdfLaTeX runtime on the Linux build host."""
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha512
from pathlib import Path
import os
import shutil
import subprocess
import tarfile

base = 'https://ftp.math.utah.edu/pub/texlive/historic/systems/texlive/2025/tlnet-final/archive/'
cache = Path('.work/texbundle')
cache.mkdir(parents=True, exist_ok=True)
packages = [line.split() for line in Path('scripts/texlive.lock').read_text().splitlines()]


def download(entry):
    digest, name = entry
    file = cache / (name + '.tar.xz')
    if not file.exists() or sha512(file.read_bytes()).hexdigest() != digest:
        subprocess.run(['curl', '-fsSL', '--retry', '3', '--max-time', '600',
                        base + file.name, '-o', file], check=True)
    if sha512(file.read_bytes()).hexdigest() != digest:
        raise ValueError('Invalid TeX Live archive: ' + name)
    return file


with ThreadPoolExecutor(6) as pool:
    archives = list(pool.map(download, packages))


root = Path('.work/texlive')
if root.exists():
    shutil.rmtree(root)
data = root / 'data'
data.mkdir(parents=True)
maps = []
binaries = {'pdftex', 'pdftex.exe', 'pdftex.dll', 'kpathsealibw64.dll', 'msvcr100.dll'}
extensions = set('.sty .tex .ltx .ini .ldf .def .cfg .clo .cls .fd .dfu .trsl .mkii'.split())
sizes = '0500 0600 0700 0800 0900 1000 1095 1200 1440 1728 2074 2488'.split()
shapes = 'rm bx ss sx tt ti sl bi cc bl'.split()
fonts = {shape + size for shape in shapes for size in sizes}
fonts.discard('tt0500')  # LH does not generate a 5 pt typewriter metric.


def extract(path, package):
    name = path.name
    if path.parts[0] == 'bin' and name in binaries:
        return root / path.parts[1] / name
    if name in ('OFL.txt', 'lppl.txt') and package.endswith('.doc'):
        return data / name
    if path.parts[0] == 'tex':
        if path.suffix not in extensions and package != 'unicode-data':
            return
        if 'locale' in path.parts and path.parent.name not in ('en', 'ru'):
            return
        if 'graphdrawing' in path.parts or 'examples' in name or name.startswith('test'):
            return
        if package == 'babel' and path.suffix == '.sty' and name != 'babel.sty':
            return
        if path.suffix == '.cls' and name != 'article.cls':
            return
        return data / 'inputs' / name
    if package == 'cm-super':
        if name == 'cm-super-ts1.enc':
            return data / name
        if path.suffix != '.pfb' or path.stem[2:] not in fonts or not name.startswith('sf'):
            return
        if (Path('src/polygon-template/fonts') / name).exists():
            return
    if path.suffix in ('.pfb', '.tfm') and path.parts[0] == 'fonts':
        if package == 'ec' and (not name.startswith('tc') or path.stem[2:] not in fonts):
            return
        return data / name


for archive, (_, package) in zip(archives, packages):
    with tarfile.open(archive, 'r|xz') as tar:
        for member in tar:
            if not member.isfile():
                continue
            path = Path(member.name.removeprefix('texmf-dist/'))
            if path.suffix == '.map' and package == 'amsfonts':
                maps.append(tar.extractfile(member).read())
            if path.name in ('cm-super-t2a.map', 'cm-super-ts1.map'):
                maps.extend(line for line in tar.extractfile(member)
                            if line.startswith((b'la', b'tc')) and line.split()[0].decode()[2:] in fonts)
            dest = extract(path, package)
            if dest:
                dest.parent.mkdir(parents=True, exist_ok=True)
                content = tar.extractfile(member).read()
                if dest.exists() and dest.read_bytes() != content:
                    raise ValueError(f'Conflicting file: {path}')
                dest.write_bytes(content)

(data / 'pdftex.map').write_bytes(b'\n'.join(maps))
(data / 'inputs/language.dat').write_text('english hyphen.tex\n=usenglish\nrussian loadhyph-ru.tex\n')
for name in ['LICENSE.TL', 'LICENSE.CTAN']:
    shutil.copyfile('/usr/share/texlive/' + name, data / name)
for name in ['GPL-2', 'GPL-3', 'LGPL-2.1', 'LGPL-3']:
    shutil.copyfile('/usr/share/common-licenses/' + name, data / name)
(data / 'NOTICE.txt').write_text(
    'TeX Live 2025, pdfTeX and Kpathsea. Individual component licenses apply.\n'
    'https://tug.org/texlive/copying.html\n'
    'https://ftp.math.utah.edu/pub/texlive/historic/systems/texlive/2025/texlive-20250308-source.tar.xz\n'
    'Package and source archives (.source.tar.xz where available):\n' + base + '\n'
    + ' '.join(n for _, n in packages) + '\nLH font metrics generated with mktextfm.\n')

# Build LH metrics in an isolated cache, never from a user's font tree.
metrics = (cache / 'metrics').resolve()
metrics.mkdir(exist_ok=True)
env = dict(PATH=os.environ['PATH'], HOME=str(metrics), TEXMFVAR=str(metrics / 'var'))
for font in sorted(fonts):
    name = 'la' + font
    tfm = metrics / 'var/fonts/tfm/lh/lh-t2a' / (name + '.tfm')
    if not tfm.exists():
        result = subprocess.run(['mktextfm', name], cwd=metrics, env=env,
                                capture_output=True, text=True)
        if result.returncode:
            raise RuntimeError(result.stderr[-800:])
        tfm = Path(result.stdout.strip())
    shutil.copyfile(tfm, data / (name + '.tfm'))
