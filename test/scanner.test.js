import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { discoverFiles, formatText, scanProject, toSarif } from '../src/scanner.js';

const cli = path.resolve('src/cli.js');

test('clean Next.js project has no findings', () => {
  const dir = fixture({
    '.env.example': 'NEXT_PUBLIC_SITE_URL=https://example.invalid\n',
    'app/page.tsx': 'export default function Page() { return process.env.SITE_NAME; }\n',
    'app/widget.tsx': "'use client';\nexport function Widget() { return process.env.NEXT_PUBLIC_SITE_URL; }\n",
    'next.config.js': 'module.exports = {};\n'
  });

  assert.deepEqual(scanProject(dir), []);
});

test('public env variable names that look secret-bearing are reported', () => {
  const dir = fixture({
    '.env': 'NEXT_PUBLIC_API_KEY=abc\nNEXT_PUBLIC_SITE_URL=https://example.invalid\n',
    'next.config.js': 'module.exports = {};\n'
  });

  const findings = scanProject(dir).filter((finding) => finding.ruleId === 'NEG001');
  assert.equal(findings.length, 1);
  assert.match(findings[0].message, /NEXT_PUBLIC_API_KEY/);
});

test('client components reading non-public process.env keys are reported', () => {
  const dir = fixture({
    'package.json': JSON.stringify({ dependencies: { next: '^16.0.0' } }),
    'app/client.tsx': "'use client';\nexport function Client() { return process.env.API_URL; }\n"
  });

  const findings = scanProject(dir);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].ruleId, 'NEG002');
});

test('server components reading non-public process.env keys are ignored', () => {
  const dir = fixture({
    'next.config.mjs': 'export default {};\n',
    'app/page.tsx': 'export default function Page() { return process.env.API_URL; }\n'
  });

  assert.deepEqual(scanProject(dir), []);
});

test('bracket process.env reads in client components are reported', () => {
  const dir = fixture({
    'next.config.js': 'module.exports = {};\n',
    'app/client.tsx': "'use client';\nexport const value = process.env['API_URL'];\n"
  });

  const findings = scanProject(dir);
  assert.equal(findings[0].ruleId, 'NEG002');
});

test('dynamic process.env access in client components is reported', () => {
  const dir = fixture({
    'next.config.js': 'module.exports = {};\n',
    'app/client.tsx': "'use client';\nexport const value = process.env[window.name];\n"
  });

  const findings = scanProject(dir);
  assert.equal(findings[0].ruleId, 'NEG005');
});

test('next.config env entries are reported because they are bundled', () => {
  const dir = fixture({
    'next.config.js': "module.exports = { env: { API_SECRET: 'abc', NEXT_PUBLIC_SITE_URL: 'https://example.invalid' } };\n"
  });

  const findings = scanProject(dir).filter((finding) => finding.ruleId === 'NEG003');
  assert.equal(findings.length, 2);
  assert.equal(findings[0].severity, 'error');
  assert.equal(findings[1].severity, 'warning');
});

test('quoted next.config env keys are reported', () => {
  const dir = fixture({
    'next.config.mjs': "export default { env: { 'PRIVATE_TOKEN': process.env.PRIVATE_TOKEN } };\n"
  });

  const findings = scanProject(dir);
  assert.equal(findings[0].ruleId, 'NEG003');
  assert.match(findings[0].message, /PRIVATE_TOKEN/);
});

test('tracked dotenv files are reported while examples are ignored', () => {
  const dir = fixture({
    'next.config.js': 'module.exports = {};\n',
    '.env': 'NEXT_PUBLIC_SITE_URL=https://example.invalid\n',
    '.env.example': 'NEXT_PUBLIC_SITE_URL=https://example.invalid\n'
  });
  spawnSync('git', ['init'], { cwd: dir });
  spawnSync('git', ['add', '.env', '.env.example'], { cwd: dir });

  const trackedFindings = scanProject(dir).filter((finding) => finding.ruleId === 'NEG004');
  assert.equal(trackedFindings.length, 1);
  assert.equal(path.basename(trackedFindings[0].filePath), '.env');
});

test('discovery skips generated and dependency directories', () => {
  const dir = fixture({
    'next.config.js': 'module.exports = {};\n',
    'app/client.tsx': "'use client';\nconsole.log(process.env.NEXT_PUBLIC_OK);\n",
    'node_modules/pkg/index.ts': "'use client';\nconsole.log(process.env.SECRET);\n",
    '.next/server/app.js': "'use client';\nconsole.log(process.env.SECRET);\n"
  });

  assert.equal(discoverFiles(dir).length, 2);
});

test('text and sarif output include rules and locations', () => {
  const dir = fixture({ 'next.config.js': 'module.exports = {};\n', 'app/client.tsx': "'use client';\nconsole.log(process.env.API_URL);\n" });
  const findings = scanProject(dir);

  assert.match(formatText(findings, dir), /app\/client\.tsx:2 NEG002/);
  const sarif = toSarif(findings, dir);
  assert.equal(sarif.runs[0].tool.driver.name, 'next-env-guard');
  assert.equal(sarif.runs[0].results[0].ruleId, 'NEG002');
});

test('cli exits 0 when clean, 1 when findings exist, and supports machine output', () => {
  const clean = fixture({ 'next.config.js': 'module.exports = {};\n', 'app/client.tsx': "'use client';\nconsole.log(process.env.NEXT_PUBLIC_OK);\n" });
  const risky = fixture({ 'next.config.js': 'module.exports = {};\n', 'app/client.tsx': "'use client';\nconsole.log(process.env.API_URL);\n" });

  assert.equal(spawnSync(process.execPath, [cli, clean]).status, 0);
  assert.equal(spawnSync(process.execPath, [cli, risky]).status, 1);

  const advisory = spawnSync(process.execPath, [cli, risky, '--no-fail'], { encoding: 'utf8' });
  assert.equal(advisory.status, 0);
  assert.match(advisory.stdout, /NEG002/);

  const json = spawnSync(process.execPath, [cli, risky, '--json'], { encoding: 'utf8' });
  const sarif = spawnSync(process.execPath, [cli, risky, '--sarif'], { encoding: 'utf8' });
  assert.equal(JSON.parse(json.stdout)[0].ruleId, 'NEG002');
  assert.equal(JSON.parse(sarif.stdout).version, '2.1.0');
});

function fixture(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'next-env-guard-'));
  for (const [relative, content] of Object.entries(files)) {
    const filePath = path.join(dir, relative);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, content);
  }
  return dir;
}
