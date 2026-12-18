"""Execution boundary for native Planner Git history in an owner-enrolled cohort."""

import json
import re
import selectors
import shlex
import subprocess
import sys
import time
from pathlib import Path

from planner_shell import literal_argv, SENSITIVE

GIT = '/usr/bin/git'
ENV = dict(PATH='/usr/bin:/bin', LANG='C.UTF-8', GIT_CONFIG_GLOBAL='/dev/null',
           GIT_CONFIG_NOSYSTEM='1', GIT_TERMINAL_PROMPT='0', GIT_OPTIONAL_LOCKS='0',
           GIT_NO_LAZY_FETCH='1', GIT_ALLOW_PROTOCOL='', GIT_NO_REPLACE_OBJECTS='1')
VERBS = ('log', 'show', 'diff', 'blame')
SEGMENT = re.compile(r'[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}')
SECRET = re.compile(r'^(?:auth|secrets?|credentials?)(?:[._-].*)?$|^id_(?:rsa|ed25519)(?:\.pub)?$|\.(?:pem|key|p12|pfx|jks|keystore)$', re.I)
ATOM = r'[A-Za-z0-9_][A-Za-z0-9_./-]*(?:[~^][0-9]*)*'
RANGE = re.compile(rf'{ATOM}(?:(?:\.\.\.|\.\.){ATOM})?')
OID = re.compile(r'(?:[0-9a-f]{40}|[0-9a-f]{64})')
COMMON = {'--stat', '--numstat', '--shortstat', '--name-only', '--name-status', '--no-patch', '-s',
          '--patch', '-p', '--no-color', '--color=never'}
HISTORY = {'--oneline', '--all', '--first-parent', '--reverse', '--topo-order', '--date-order',
           '--no-merges', '--merges', '--ancestry-path', '--full-history', '--simplify-merges', '--follow'}
DIFF = {'--check', '--summary', '--ignore-space-change', '--ignore-all-space', '--ignore-blank-lines',
        '-w', '-b', '--no-renames', '--find-renames'}
BLAME = {'--line-porcelain', '--porcelain', '--show-email', '--show-number', '-w', '--root'}
FORMATS = re.compile(r"(?:[A-Za-z0-9 _,.:|/@()=\-]|%%|%[HhTtPpanNesf]|%a[nNeEdDtTirIs]|%c[nNeEdDtTirIs]|%x(?:09|20|2c|3a|7c))+")
DATES = {'short', 'iso', 'iso-strict', 'relative', 'unix', 'default'}


def physical_dir(value):
    p = Path(value)
    if not p.is_absolute() or p.resolve(strict=True) != p or not p.is_dir():
        raise ValueError('Git history requires a physical directory')
    return p


def project_at(value, roots):
    directory = physical_dir(value)
    for root in roots:
        if directory.is_relative_to(root):
            physical_dir(root)
            git = physical_dir(root / '.git')
            physical_dir(git / 'objects')
            if any((git / name).exists() or (git / name).is_symlink()
                   for name in ('commondir', 'objects/info/alternates', 'objects/info/http-alternates')):
                raise ValueError('Redirected Git stores are not supported')
            for entry in (directory, *directory.parents):
                if entry == root:
                    return root
                marker = entry / '.git'
                if marker.exists() or marker.is_symlink():
                    raise ValueError('Nested repositories are not enrolled')
    raise ValueError('Git history cannot leave the enrolled projects')


def file_path(value):
    if (len(value) > 1024 or SENSITIVE.search(value) or
            not all(SEGMENT.fullmatch(part) and not SECRET.search(part) for part in value.split('/'))):
        raise ValueError('Use a literal, non-sensitive repository-relative path')
    return value


def validate_ref(ref):
    if (len(ref) > 220 or not RANGE.fullmatch(ref) or '....' in ref or
            any('..' in term or any(not SEGMENT.fullmatch(part) for part in re.split(r'[/~^]', term) if part)
                for term in re.split(r'\.{2,3}', ref)) or
            any(term.endswith(('/', '.lock')) or '//' in term for term in re.split(r'\.{2,3}', ref))):
        raise ValueError('Use local commit refs or commit ranges, not revision search expressions')


def count(value, maximum=1000):
    if not re.fullmatch(r'[0-9]{1,5}', value) or not 1 <= int(value) <= maximum:
        raise ValueError(f'Numeric Git option must be between 1 and {maximum}')
    return value


def parse(command):
    if not isinstance(command, str) or len(command) > 8192 or any(ord(c) < 32 for c in command):
        raise ValueError('A single literal Git history command is required')
    words = literal_argv(command)
    if len(words) < 2 or words[0] != 'git' or words[1] not in VERBS:
        raise ValueError('Use git log, show, diff or blame')
    verb = words[1]
    args = iter(words[2:])
    options, refs, paths = [], [], []
    bounded, pickaxe = False, False
    for word in args:
        if word == '--':
            paths = [file_path(p) for p in args]
            break
        if not word.startswith('-'):
            ref, sep, file = word.partition(':')
            validate_ref(ref)
            if sep:
                if verb != 'show' or '..' in ref:
                    raise ValueError('Only git show REF:path accepts blob notation')
                file_path(file)
            refs.append(word)
            continue
        if word in (BLAME if verb == 'blame' else COMMON | (HISTORY if verb in ('log', 'show') else DIFF)):
            options.append(word)
            continue
        if verb in ('log', 'show') and (word in ('-n', '--max-count') or re.fullmatch(r'-n?[0-9]+|--max-count=[0-9]+', word)):
            value = next(args, '') if word in ('-n', '--max-count') else re.sub(r'^(?:-n?|--max-count=)', '', word)
            options.append('--max-count=' + count(value))
            bounded = True
        elif verb == 'log' and word.startswith(('--since=', '--until=', '--after=', '--before=', '--grep=', '--author=')) and 0 < len(word.split('=', 1)[1]) <= 256:
            options.append(word)
        elif verb in ('log', 'show') and word.startswith(('--format=', '--pretty=')) and FORMATS.fullmatch(word.split('=', 1)[1]):
            options.append(word)
        elif verb in ('log', 'show') and word.startswith('--date=') and word.split('=', 1)[1] in DATES:
            options.append(word)
        elif verb in ('log', 'diff') and word.startswith(('-S', '-G')):
            value = word[2:] or next(args, '')
            if not value or len(value) > 512:
                raise ValueError('Use a nonempty, bounded literal or regex for -S/-G')
            options.extend([word[:2], value])
            pickaxe = True
        elif verb == 'blame' and word == '-L':
            value = next(args, '')
            if not re.fullmatch(r'[1-9]\d{0,6},[1-9]\d{0,6}', value):
                raise ValueError('Use numeric blame lines, such as -L 12,30')
            options.extend([word, value])
        elif verb == 'diff' and word.startswith('--unified='):
            value = word.split('=', 1)[1]
            options.append('--unified=' + ('0' if value == '0' else count(value, 200)))
        else:
            raise ValueError('Git option is outside the read-only history contract')
    if verb == 'diff' and (not paths or len(refs) not in (1, 2) or len(refs) == 1 and '..' not in refs[0]):
        raise ValueError('Use a comparison of two committed revisions and explicit paths after --')
    if verb == 'blame' and (len(paths) != 1 or len(refs) > 1 or any('..' in ref for ref in refs)):
        raise ValueError('Use git blame [ref] -- path')
    if verb == 'blame' and not refs:
        refs = ['HEAD']
    if verb == 'show' and (len(refs) > 1 or any('..' in ref for ref in refs)):
        raise ValueError('Use one commit or REF:path for git show')
    if pickaxe and not paths or '--follow' in options and len(paths) != 1:
        raise ValueError('Pickaxe and rename-follow require explicit paths')
    # Unscoped history and rename traversal cannot emit arbitrary file contents.
    if verb in ('log', 'show') and (not paths or '--follow' in options):
        if not (verb == 'show' and refs and ':' in refs[0]):
            if any(option in options for option in ('-p', '--patch', '--stat', '--numstat', '--shortstat', '--name-only', '--name-status')):
                raise ValueError('Patch and file output require explicit paths and no rename traversal')
            options.append('--no-patch')
    if verb == 'log' and not bounded:
        options.append('--max-count=100')
    return verb, options, refs, paths


def bound(source, target):
    file = Path(__file__).resolve().with_name('planner-git-history.json')
    if file.is_symlink():
        raise ValueError('Invalid owner Git history enrollment')
    policy = json.loads(file.read_text())
    workspace = physical_dir(policy['workspace'])
    products = policy['products']
    if (workspace == workspace.parent or set(policy) != {'workspace', 'products'} or
            not isinstance(products, list) or not products or any(not re.fullmatch(r'[a-z0-9]+(?:-[a-z0-9]+)*', product) for product in products)):
        raise ValueError('Invalid owner Git history enrollment')
    roots = [workspace / product for product in products]
    project_at(source, roots)
    return project_at(target, roots)


def git_args(command, source, target, resolve=False):
    root = bound(source, target)
    verb, options, refs, paths = parse(command)
    base = [GIT, '--no-pager', '--no-optional-locks', '--literal-pathspecs',
            '--git-dir', str(root / '.git'), '--work-tree', str(root),
            '-c', 'core.fsmonitor=false', '-c', 'diff.submodule=short', '-c', 'log.showSignature=false']
    if resolve:
        def metadata(*args):
            try:
                return subprocess.check_output([*base, *args], stderr=subprocess.DEVNULL, cwd=root,
                                               env=ENV, text=True, timeout=3).strip()
            except subprocess.SubprocessError:
                raise ValueError('Git could not resolve a local committed revision or file') from None

        def normalize(value):
            ref, sep, file = value.partition(':')
            terms = re.split(r'(\.{2,3})', ref)
            for index in range(0, len(terms), 2):
                oid = metadata('rev-parse', '--verify', '--end-of-options', terms[index] + '^{commit}')
                if not OID.fullmatch(oid):
                    raise ValueError('Git did not return a commit')
                terms[index] = oid
            canon = ''.join(terms) + (sep + file if sep else '')
            if sep and metadata('cat-file', '-t', canon) != 'blob':
                raise ValueError('git show REF:path requires a single file')
            return canon
        refs = [normalize(value) for value in refs]
    fixed = ['--no-textconv'] if verb == 'blame' else ['--no-ext-diff', '--no-textconv']
    if verb in ('log', 'show'):
        fixed += ['--no-show-signature', '--no-notes']
    return [*base, verb, *fixed, *options, *refs, '--', *paths], root


def execute(command, source, target):
    args, root = git_args(command, source, target, resolve=True)
    deadline, remaining = time.monotonic() + 15, 256 * 1024
    with subprocess.Popen(args, cwd=root, env=ENV, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL) as process:
        try:
            with selectors.DefaultSelector() as selector:
                selector.register(process.stdout, selectors.EVENT_READ)
                while remaining:
                    if not selector.select(max(0, deadline - time.monotonic())):
                        raise ValueError('Git history exceeded the time limit')
                    chunk = process.stdout.read1(min(remaining, 8192))
                    if not chunk:
                        break
                    remaining -= len(chunk)
                    sys.stdout.buffer.write(chunk)
                if not remaining:
                    raise ValueError('Git history output truncated; narrow paths, refs or range')
            if process.wait(timeout=max(0.1, deadline - time.monotonic())):
                raise ValueError('Git could not resolve the local refs or paths')
        finally:
            if process.poll() is None:
                process.kill()


if __name__ == '__main__':
    try:
        if sys.argv[1:] == ['--route']:
            request = json.load(sys.stdin)
            fields = [request[key] for key in ('command', 'source', 'target')]
            git_args(*fields)
            print(shlex.join(['python3', str(Path(__file__).resolve().with_name('planner_shell.py')), '--native-git-history', *fields]))
        else:
            raise ValueError('This script is only the internal Git history validator')
    except (OSError, ValueError, TypeError, KeyError):
        print('Planner Git history rejected this scope, argument or operation.', file=sys.stderr)
        sys.exit(2)
