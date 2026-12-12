// deploy/rpi/deploy.sh, run for real with stand-in `docker`, `curl` and `sleep` commands
// on PATH: it syncs a fake checkout into a temp deploy dir and records the commands it
// would run. The Pi's .env is written from the GitHub Environment's values, which the
// workflow passes in as environment variables.
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const SCRIPT = path.join(__dirname, '../../deploy/rpi/deploy.sh');

const REQUIRED = {
  POSTGRES_PASSWORD: 'pg-secret-123',
  REDIS_PASSWORD: 'redis-secret-456',
  SESSION_SECRET: 'session-secret-789',
  APP_BASE_URL: 'https://pi.example.ts.net',
};

function stub(dir, name, body) {
  const file = path.join(dir, name);
  fs.writeFileSync(file, `#!/bin/bash\n${body}\n`);
  fs.chmodSync(file, 0o755);
}

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'deploy-test-'));
  const src = path.join(root, 'src');
  const bin = path.join(root, 'bin');
  fs.mkdirSync(path.join(src, 'deploy/rpi'), { recursive: true });
  fs.mkdirSync(bin);
  fs.copyFileSync(
    path.join(__dirname, '../../deploy/rpi/docker-compose.override.yml'),
    path.join(src, 'deploy/rpi/docker-compose.override.yml'),
  );
  fs.writeFileSync(path.join(src, 'app.js'), 'code');
  const log = path.join(root, 'calls.log');
  stub(bin, 'docker', `echo "docker $*" >> "${log}"\n[ "$2" = version ] && echo 2.30.0\nexit 0`);
  stub(bin, 'curl', `echo "curl $*" >> "${log}"\nexit 0`);
  stub(bin, 'sleep', 'exit 0');
  return { root, src, bin, log, deployDir: path.join(root, 'deploy') };
}

function run(t, env) {
  const result = spawnSync('bash', [SCRIPT, t.src], {
    encoding: 'utf8',
    env: { PATH: `${t.bin}:${process.env.PATH}`, HOME: t.root, DEPLOY_DIR: t.deployDir, ...env },
  });
  const calls = fs.existsSync(t.log) ? fs.readFileSync(t.log, 'utf8') : '';
  return { ...result, output: result.stdout + result.stderr, calls };
}

function readEnv(t) {
  return fs.readFileSync(path.join(t.deployDir, '.env'), 'utf8');
}

describe('deploy.sh', () => {
  let t;
  beforeEach(() => {
    t = setup();
  });
  afterEach(() => fs.rmSync(t.root, { recursive: true, force: true }));

  it('writes .env from the environment, readable only by the runner user', () => {
    const r = run(t, { ...REQUIRED, OLLAMA_MODEL: 'qwen3.5:4b', WEB_PORT: '8090' });

    expect(r.status).toBe(0);
    const env = readEnv(t);
    expect(env).toContain("POSTGRES_PASSWORD='pg-secret-123'");
    expect(env).toContain("APP_BASE_URL='https://pi.example.ts.net'");
    expect(env).toContain("OLLAMA_MODEL='qwen3.5:4b'");
    expect(env).toContain("WEB_PORT='8090'");
    expect(fs.statSync(path.join(t.deployDir, '.env')).mode & 0o777).toBe(0o600);
  });

  it('leaves unset optional settings out, so the Compose defaults apply', () => {
    run(t, REQUIRED);

    expect(readEnv(t)).not.toMatch(/OLLAMA_MODEL|SMTP_HOST|WEB_PORT/);
  });

  it('replaces an older .env on every deploy', () => {
    fs.mkdirSync(t.deployDir);
    fs.writeFileSync(path.join(t.deployDir, '.env'), "OLD_KEY='stale'\n");

    run(t, REQUIRED);

    expect(readEnv(t)).not.toContain('OLD_KEY');
  });

  it('stops before touching Docker when a required value is missing, naming it', () => {
    const { SESSION_SECRET, ...rest } = REQUIRED;

    const r = run(t, rest);

    expect(r.status).not.toBe(0);
    expect(r.output).toContain('SESSION_SECRET');
    expect(r.calls).toBe('');
  });

  it('refuses a value it cannot quote safely, naming the setting but not the value', () => {
    const r = run(t, { ...REQUIRED, SMTP_PASS: "it's-secret" });

    expect(r.status).not.toBe(0);
    expect(r.output).toContain('SMTP_PASS');
    expect(r.output).not.toContain("it's-secret");
    expect(r.calls).toBe('');
  });

  it('never prints a secret value', () => {
    const r = run(t, { ...REQUIRED, SMTP_PASS: 'smtp-secret-000' });

    for (const secret of [...Object.values(REQUIRED), 'smtp-secret-000']) {
      expect(r.output).not.toContain(secret);
    }
  });

  it('checks health on APP_PORT from the environment', () => {
    const r = run(t, { ...REQUIRED, APP_PORT: '3005' });

    expect(r.calls).toContain('http://127.0.0.1:3005/health');
  });

  it('writes the Tailscale auth key when one is set, without printing it', () => {
    const r = run(t, { ...REQUIRED, TS_AUTHKEY: 'tskey-auth-test-111' });

    expect(r.status).toBe(0);
    expect(readEnv(t)).toContain("TS_AUTHKEY='tskey-auth-test-111'");
    expect(r.output).not.toContain('tskey-auth-test-111');
  });
});

// A setting deploy.sh knows but the workflow never passes is silently missing on the Pi.
describe('ci-cd.yml deploy step', () => {
  it('passes every setting deploy.sh writes to .env', () => {
    const script = fs.readFileSync(SCRIPT, 'utf8');
    const workflow = fs.readFileSync(path.join(__dirname, '../../.github/workflows/ci-cd.yml'), 'utf8');
    const keys = [...script.matchAll(/^(?:REQUIRED|OPTIONAL)_KEYS=\(([^)]*)\)/gm)]
      .flatMap((m) => m[1].split(/\s+/))
      .filter(Boolean);

    expect(keys).toContain('TS_AUTHKEY');
    for (const key of keys) {
      expect(workflow).toMatch(new RegExp(`^\\s+${key}: \\$\\{\\{ (secrets|vars)\\.${key} \\}\\}$`, 'm'));
    }
  });
});
