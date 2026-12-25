"""RustPass 0.2.1 CLI smoke test. Python 3.9+, no packages required.
Windows: py -3 relay_smoke.py ./rustpass-cli.exe
Linux: python3 relay_smoke.py ./rustpass-cli
Only pass a verified executable. Never supply a real database or credentials.
"""
from pathlib import Path
import json
import secrets
import subprocess
import sys
import tempfile


def require(ok, message):
    if not ok:
        raise RuntimeError(message)


def test(exe, root):
    # The CLI treats a leading group matching the database stem as its root.
    db = root / 'fixture.kdbx'
    store = root / 'profiles.json'
    env = root / '.env.rp'
    master, value, replacement = [secrets.token_hex(20) for _ in range(3)]
    profile = ['--profile', 'relaytest', '--profile-store', str(store)]
    ref = 'rp://Lab/Database/password'
    key = 'POSTGRES_PASSWORD'

    def run(args, answers=(), success=True):
        proc = subprocess.run([str(exe), *args], cwd=root, timeout=120,
                              input=('\n'.join([master, *answers]) + '\n').encode(),
                              capture_output=True)
        for secret in (master, value, replacement):
            require(secret.encode() not in proc.stdout + proc.stderr,
                    'Synthetic secret in output of ' + args[0])
        if (proc.returncode == 0) != success:
            # Only the isolated, synthetic fixture is used here.
            print((proc.stdout + proc.stderr).decode('utf-8', 'replace')[-1200:])
        require((proc.returncode == 0) == success,
                f'{args[0]} unexpected exit {proc.returncode}')
        return proc.stdout

    def check(expected):
        before = db.read_bytes(), env.read_bytes(), store.read_bytes()
        raw = run(['check', '--json', *profile], success=expected == 'OK')
        require(before == (db.read_bytes(), env.read_bytes(), store.read_bytes()),
                'check modified a fixture')
        report = json.loads(raw)
        rows = [(r['name'], r['status']) for r in report['results']]
        require(rows == [(key, expected)], 'Expected status ' + expected)
        print('PASS check', expected, '| unchanged files, no test secret in output')

    run(['db-create', '-p', '-t', '150', str(db)], [master])
    run(['mkdir', str(db), 'Lab'])
    add = ['add', '-p', '-u', 'demo', str(db), 'Lab/Database']
    run(add, [value])
    (root / '.env.example').write_text(key + '=\n', encoding='utf-8')
    init = ['init', *profile, str(db)]
    original = db.read_bytes()
    run(init, [ref, 'n'])
    require(not env.exists() and not store.exists() and db.read_bytes() == original,
            'Cancelled init wrote files')
    print('PASS cancelled init')
    run(init, [ref, 'y'])
    require(env.read_text(encoding='utf-8').strip() == key + '=' + ref,
            'Unexpected mapping')
    require(db.read_bytes() == original, 'init modified the KDBX')
    for path in [store, env]:
        require(all(s.encode() not in path.read_bytes() for s in (master, value)),
                'Synthetic secret in profile or mapping')
    print('PASS explicit approval')
    check('OK')
    import os
    if os.getenv('GITHUB_ACTIONS') == 'true':
        token = run(['unlock',str(db)]).strip().decode()
        require(bool(token),'session')
        child = "import os,sys;sys.exit(0 if 'RUSTPASS_SESSION' not in os.environ and os.getenv('POSTGRES_PASSWORD') else 2)"
        probe = subprocess.run([str(exe),'run',*profile,'--',sys.executable,'-c',child],cwd=root,
                               input=b'',env={**os.environ,'RUSTPASS_SESSION':token},capture_output=True)
        run(['lock'])
        require(probe.returncode==0,'session child')
        print('PASS unlock, run without forwarding session, lock')
    if '--compose' in sys.argv[2:]:
        import os
        (root / 'compose.yaml').write_text("""services:
  db:
    image: postgres:16-alpine
    environment:
      POSTGRES_PASSWORD: ${POSTGRES_PASSWORD:?required}
    tmpfs:
      - /var/lib/postgresql/data
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -h 127.0.0.1 -U postgres"]
      interval: 2s
      timeout: 3s
      retries: 30
""", encoding='utf-8')

        def compose(*args):
            result = subprocess.run([str(exe),'run',*profile,'--','docker','compose','-p','relayfixture',*args],
                                    cwd=root, input=(master+'\n').encode(),
                                    env={k:v for k,v in os.environ.items() if k!=key},
                                    capture_output=True, timeout=180)
            require(result.returncode == 0, 'Compose failed: ' + args[0])
            return result.stdout.strip()

        template = root / 'compose.tpl'
        template.write_text((root/'compose.yaml').read_text().replace('${POSTGRES_PASSWORD:?required}', '{{ '+ref+' }}'))
        rendered = subprocess.run([str(exe),'inject',*profile,str(template)],cwd=root,
                                  input=(master+'\n').encode(),capture_output=True)
        require(rendered.returncode == 0 and value.encode() in rendered.stdout, 'inject value')
        validated = subprocess.run(['docker','compose','-f','-','config','--quiet'],cwd=root,
                                   input=rendered.stdout, capture_output=True)
        require(validated.returncode == 0, 'Compose rejected template')
        print('PASS inject to Compose stdin')
        try:
            compose('up', '-d', '--wait')
            check('OK')
            result = compose('exec', '-T', 'db', 'sh', '-c',
                             'PGPASSWORD="$POSTGRES_PASSWORD" psql -h 127.0.0.1 -U postgres -Atc "SELECT 1"')
            require(result == b'1', 'SQL check failed')
            print('PASS Compose PostgreSQL TCP login and SELECT 1')
        finally:
            compose('down', '-v')
    saved = env.read_bytes()
    env.write_text(key + '=rp://Lab/Database/username\n', encoding='utf-8')
    check('UNAPPROVED')
    run(['run',*profile,'--',sys.executable,'-c',"open('started','w').close()"],success=False)
    require(not (root/'started').exists(),'unapproved start')
    (root/'bad.tpl').write_text('prefix {{ rp://Lab/Database/username }}')
    require(not run(['inject',*profile,'bad.tpl'],success=False),'partial output')
    print('PASS unapproved run and inject refused')
    env.write_bytes(saved)
    run(['edit', '-t', 'Renamed', str(db), 'Lab/Database'])
    print('After rename')
    check('OK')
    run(add, [replacement])
    print('After a different entry takes the original path')
    check('ENTRY_CHANGED')


if __name__ == '__main__':
    if len(sys.argv) not in (2, 3) or not Path(sys.argv[1]).is_file():
        sys.exit('Pass the path to the verified rustpass-cli executable.')
    try:
        with tempfile.TemporaryDirectory(prefix='relay-smoke-') as tmp:
            test(Path(sys.argv[1]).resolve(), Path(tmp))
    except (RuntimeError, OSError, ValueError, KeyError, subprocess.TimeoutExpired) as err:
        sys.exit('FAIL: ' + str(err))
    print('PASS all checks. Temporary project removed.')