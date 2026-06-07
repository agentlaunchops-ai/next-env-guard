import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

export const rules = {
  NEG001: 'Public Next.js env variable name looks secret-bearing',
  NEG002: 'Client component reads a non-public process.env key',
  NEG003: 'next.config env value is bundled into browser code',
  NEG004: 'Non-example dotenv file is tracked by git',
  NEG005: 'Client component uses dynamic process.env access',
  NEG000: 'Next env guard parse error'
};

const envFilePattern = /^\.env(?:\..+)?$/;
const exampleEnvPattern = /^\.env(?:\..+)?\.(?:example|sample|template)$|^\.env\.(?:example|sample|template)$/;
const sourceExtPattern = /\.(?:[cm]?[jt]sx?)$/;
const nextConfigPattern = /^next\.config\.(?:[cm]?[jt]s)$/;
const ignoredDirs = new Set(['.git', 'node_modules', 'dist', 'build', 'coverage', '.next', 'out', '.turbo']);
const secretNamePattern = /(?:SECRET|TOKEN|PASSWORD|PASSWD|PRIVATE|API[_-]?KEY|AUTH|BEARER|SESSION|COOKIE|JWT|CLIENT[_-]?SECRET)/i;
const publicPrefix = 'NEXT_PUBLIC_';

export function scanProject(rootDir) {
  const root = path.resolve(rootDir);
  const files = discoverFiles(root);
  const isNextProject = hasNextEvidence(files, root);
  if (!isNextProject) return [];

  const tracked = trackedFiles(root);
  const findings = [];

  for (const filePath of files) {
    const base = path.basename(filePath);
    if (envFilePattern.test(base)) {
      findings.push(...scanEnvFile(filePath));
    }
    if (nextConfigPattern.test(base)) {
      findings.push(...scanNextConfig(filePath));
    }
    if (sourceExtPattern.test(base)) {
      findings.push(...scanSourceFile(filePath));
    }
  }

  for (const relative of tracked) {
    const base = path.basename(relative);
    if (envFilePattern.test(base) && !exampleEnvPattern.test(base)) {
      findings.push(finding('NEG004', 'non-example dotenv file is tracked by git', path.join(root, relative), 1, 'error'));
    }
  }

  return findings.sort((a, b) => a.filePath.localeCompare(b.filePath) || a.line - b.line || a.ruleId.localeCompare(b.ruleId));
}

function hasNextEvidence(files, rootDir) {
  if (files.some((filePath) => nextConfigPattern.test(path.basename(filePath)))) return true;

  const packagePath = path.join(rootDir, 'package.json');
  try {
    const pkg = JSON.parse(fs.readFileSync(packagePath, 'utf8'));
    return ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'].some((field) =>
      Boolean(pkg[field] && Object.prototype.hasOwnProperty.call(pkg[field], 'next'))
    );
  } catch {
    return false;
  }
}

export function discoverFiles(rootDir) {
  const found = [];
  walk(path.resolve(rootDir), found);
  return found.sort();
}

function walk(dir, found) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (!ignoredDirs.has(entry.name)) walk(path.join(dir, entry.name), found);
      continue;
    }
    if (!entry.isFile()) continue;
    const fullPath = path.join(dir, entry.name);
    if (envFilePattern.test(entry.name) || sourceExtPattern.test(entry.name) || nextConfigPattern.test(entry.name)) {
      found.push(fullPath);
    }
  }
}

function scanEnvFile(filePath) {
  const findings = [];
  const text = fs.readFileSync(filePath, 'utf8');
  const lines = text.split(/\r?\n/);

  lines.forEach((line, index) => {
    const parsed = parseEnvLine(line);
    if (!parsed) return;
    if (parsed.key.startsWith(publicPrefix) && secretNamePattern.test(parsed.key)) {
      findings.push(
        finding('NEG001', `public env variable "${parsed.key}" looks secret-bearing`, filePath, index + 1, 'error')
      );
    }
  });

  return findings;
}

function scanNextConfig(filePath) {
  const text = fs.readFileSync(filePath, 'utf8');
  const envBlock = extractObjectBlock(text, 'env');
  if (!envBlock) return [];

  const findings = [];
  const keyPattern = /(?:^\s*|[,{]\s*)(?:['"`]([A-Za-z_][A-Za-z0-9_]*)['"`]|([A-Za-z_][A-Za-z0-9_]*))\s*:/g;
  let match;

  while ((match = keyPattern.exec(envBlock.body))) {
    const key = match[1] || match[2];
    const severity = secretNamePattern.test(key) || !key.startsWith(publicPrefix) ? 'error' : 'warning';
    findings.push(
      finding('NEG003', `next.config env key "${key}" is bundled into browser code`, filePath, lineAt(text, envBlock.start + match.index), severity)
    );
  }

  return dedupe(findings);
}

function scanSourceFile(filePath) {
  const text = fs.readFileSync(filePath, 'utf8');
  if (!isClientComponent(text)) return [];

  const findings = [];
  const dotPattern = /(?:^|[^\w$.])process\.env\.([A-Za-z_$][\w$]*)/g;
  let match;

  while ((match = dotPattern.exec(text))) {
    const key = match[1];
    if (key.startsWith(publicPrefix)) continue;
    findings.push(
      finding('NEG002', `process.env.${key} is not exposed to client components by Next.js`, filePath, lineAt(text, match.index), 'warning')
    );
  }

  const dynamicPattern = /process\.env\s*\[\s*[^'"\]]/g;
  while ((match = dynamicPattern.exec(text))) {
    findings.push(
      finding('NEG005', 'dynamic process.env access in a client component is not statically inlined', filePath, lineAt(text, match.index), 'warning')
    );
  }

  const stringBracketPattern = /process\.env\s*\[\s*(['"`])([A-Za-z_][A-Za-z0-9_]*)\1\s*\]/g;
  while ((match = stringBracketPattern.exec(text))) {
    const key = match[2];
    if (key.startsWith(publicPrefix)) continue;
    findings.push(
      finding('NEG002', `process.env["${key}"] is not exposed to client components by Next.js`, filePath, lineAt(text, match.index), 'warning')
    );
  }

  return findings;
}

function isClientComponent(text) {
  const withoutComments = text.replace(/^\s*\/\/.*$/gm, '').trimStart();
  return /^(['"])use client\1\s*;?/.test(withoutComments);
}

function extractObjectBlock(text, key) {
  const keyMatch = new RegExp(`${key}\\s*:\\s*\\{`, 'm').exec(text);
  if (!keyMatch) return null;

  const openIndex = text.indexOf('{', keyMatch.index);
  let depth = 0;
  for (let index = openIndex; index < text.length; index += 1) {
    const char = text[index];
    if (char === '{') depth += 1;
    if (char === '}') depth -= 1;
    if (depth === 0) {
      return { body: text.slice(openIndex + 1, index), start: openIndex + 1 };
    }
  }
  return null;
}

function parseEnvLine(line) {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith('#')) return null;
  const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(trimmed);
  return match ? { key: match[1] } : null;
}

function trackedFiles(rootDir) {
  const result = spawnSync('git', ['-C', rootDir, 'ls-files'], { encoding: 'utf8' });
  if (result.status !== 0) return [];
  return result.stdout.split(/\r?\n/).filter(Boolean);
}

function lineAt(text, offset) {
  return text.slice(0, offset).split(/\r?\n/).length;
}

function dedupe(findings) {
  const seen = new Set();
  return findings.filter((item) => {
    const key = `${item.ruleId}:${item.filePath}:${item.line}:${item.message}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function finding(ruleId, message, filePath, line, severity) {
  return { ruleId, message, filePath, line, severity };
}

export function formatText(findings, rootDir = process.cwd()) {
  if (findings.length === 0) return 'next-env-guard: no findings';
  return findings
    .map((item) => {
      const rel = path.relative(rootDir, item.filePath) || item.filePath;
      return `${rel}:${item.line} ${item.ruleId} ${item.message}`;
    })
    .join('\n');
}

export function toSarif(findings, rootDir = process.cwd()) {
  const usedRules = new Set(findings.map((item) => item.ruleId));
  return {
    version: '2.1.0',
    $schema: 'https://json.schemastore.org/sarif-2.1.0.json',
    runs: [
      {
        tool: {
          driver: {
            name: 'next-env-guard',
            informationUri: 'https://github.com/agentlaunchops-ai/next-env-guard',
            rules: Object.entries(rules)
              .filter(([id]) => usedRules.has(id))
              .map(([id, shortDescription]) => ({
                id,
                shortDescription: { text: shortDescription }
              }))
          }
        },
        results: findings.map((item) => ({
          ruleId: item.ruleId,
          level: item.severity === 'error' ? 'error' : 'warning',
          message: { text: item.message },
          locations: [
            {
              physicalLocation: {
                artifactLocation: { uri: path.relative(rootDir, item.filePath) || item.filePath },
                region: { startLine: item.line }
              }
            }
          ]
        }))
      }
    ]
  };
}
