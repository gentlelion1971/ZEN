"""One-time, digest-pinned source transfer into the ZEN develop branch."""
from pathlib import Path, PurePosixPath
import hashlib
import os
import stat
import sys
import zipfile

EXPECTED = 'de5ccbb50408ca33ea2e4866239bd88fba8f20761ddbba6ef2f4148ff155158e'
ROOTS = {'src', 'scripts', 'test', 'python', 'companion-ios', 'docs', 'voice-eval'}
ROOT_FILES = {'LICENSE', '.gitignore', 'package.json', 'package-lock.json', 'tsconfig.json',
              'tsconfig.main.json', 'tsconfig.preload.json', 'tsconfig.renderer.json',
              'vite.config.ts', 'electron-builder.yml', 'image-model.js', 'image-turn.js',
              'math-function.js', 'ARCHITECTURE-DESKTOP.md', 'INSTALL-MACOS.command',
              'INSTALL-OPENBUDDY.cmd', 'INSTALL-OPENBUDDY.ps1', 'INSTALL-OPENBUDDY.sh',
              'INSTALL-UPDATE.cmd', 'INSTALL-UPDATE.ps1', 'UPDATE-LINUX.sh', 'UPDATE-WINDOWS.cmd'}
FORBIDDEN = {'.git', '.github', 'node_modules', 'dist', 'dist-packaged', '__pycache__', 'venv'}

def import_source(archive: Path, root: Path):
    if hashlib.sha256(archive.read_bytes()).hexdigest() != EXPECTED:
        raise ValueError('Source digest mismatch; nothing imported')
    staged = []
    seen = set()
    with zipfile.ZipFile(archive) as z:
        entries = z.infolist()
        if len(entries) != 278 or sum(i.file_size for i in entries) > 20 * 1024 * 1024:
            raise ValueError('Unexpected archive size or file count')
        for item in entries:
            p = PurePosixPath(item.filename)
            parts = p.parts
            mode = item.external_attr >> 16
            if (not parts or p.is_absolute() or str(p) != item.filename or '\\' in item.filename
                    or any(x in FORBIDDEN or x in {'.', '..'} or ':' in x or x.startswith('.env') for x in parts)
                    or item.is_dir() or not stat.S_ISREG(mode)
                    or not (parts[0] in ROOTS or item.filename in ROOT_FILES)
                    or item.filename.casefold() in seen):
                raise ValueError('Unexpected source path: ' + item.filename)
            seen.add(item.filename.casefold())
            dest = root.joinpath(*parts)
            if any(parent.is_symlink() for parent in (dest, *dest.parents)):
                raise ValueError('Symlink in destination: ' + item.filename)
            data = z.read(item)
            if dest.exists() and (not dest.is_file() or dest.read_bytes() != data):
                raise ValueError('Refusing to overwrite existing different file: ' + item.filename)
            staged.append((dest, data, mode))
    for dest, data, mode in staged:
        dest.parent.mkdir(parents=True, exist_ok=True)
        if not dest.exists():
            dest.write_bytes(data)
            os.chmod(dest, 0o755 if mode & 0o111 else 0o644)
    print(f'Verified and imported {len(staged)} source files')

if __name__ == '__main__':
    import_source(Path(sys.argv[1]), Path.cwd())
