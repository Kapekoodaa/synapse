#!/usr/bin/env node
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';

const ROOT = resolve(process.cwd());
const LICENSE_FILE = /^(?:licen[cs]e|copying|notice|unlicense)(?:[.-].+)?$/i;
const PACKAGE_NAME = /^(?:@[a-z0-9-~][a-z0-9._~-]*\/)?[a-z0-9-~][a-z0-9._~-]*$/i;

function warn(message) {
  process.stderr.write(`${message}\n`);
}

function fail(message) {
  warn(message);
  process.exit(1);
}

function compareText(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function escapeHtml(text) {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

function isSafePackageName(name) {
  return typeof name === 'string' && PACKAGE_NAME.test(name) && !name.includes('..');
}

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

function licenseId(pkg) {
  const value = pkg.license ?? pkg.licenses;
  if (typeof value === 'string' && value.trim()) return value.trim();
  if (value && typeof value === 'object' && !Array.isArray(value) && typeof value.type === 'string') {
    return value.type.trim() || 'UNKNOWN';
  }
  if (Array.isArray(value)) {
    const parts = value
      .map((entry) => (typeof entry === 'string' ? entry : entry && typeof entry.type === 'string' ? entry.type : ''))
      .map((entry) => entry.trim())
      .filter(Boolean);
    if (parts.length) return parts.join(' OR ');
  }
  return 'UNKNOWN';
}

function isInside(root, target) {
  return target === root || target.startsWith(root.endsWith(sep) ? root : root + sep);
}

function resolvePackageRoot(name, fromDir) {
  let dir = resolve(fromDir);
  for (;;) {
    const candidate = join(dir, 'node_modules', name);
    const manifest = join(candidate, 'package.json');
    if (existsSync(manifest)) {
      try {
        const realRoot = realpathSync(candidate);
        if (existsSync(join(realRoot, 'package.json')) && statSync(realRoot).isDirectory()) {
          return realRoot;
        }
      } catch {
        // Broken symlink or unreadable package root.
      }
    }
    if (dir === ROOT) return null;
    const parent = dirname(dir);
    if (parent === dir || !isInside(ROOT, parent)) return null;
    dir = parent;
  }
}

function dependencyEntries(pkg) {
  const required = pkg.dependencies && typeof pkg.dependencies === 'object' ? pkg.dependencies : {};
  const optional = pkg.optionalDependencies && typeof pkg.optionalDependencies === 'object' ? pkg.optionalDependencies : {};
  const peers = pkg.peerDependencies && typeof pkg.peerDependencies === 'object' ? pkg.peerDependencies : {};
  const peerMeta = pkg.peerDependenciesMeta && typeof pkg.peerDependenciesMeta === 'object' ? pkg.peerDependenciesMeta : {};
  const names = new Set([...Object.keys(required), ...Object.keys(optional), ...Object.keys(peers)]);
  return [...names].sort(compareText).map((name) => {
    const optionalPeer = Boolean(peerMeta[name] && peerMeta[name].optional);
    const isOptional = Object.hasOwn(optional, name) || (Object.hasOwn(peers, name) && !Object.hasOwn(required, name)) || optionalPeer;
    return { name, optional: isOptional };
  });
}

function listLicenseFiles(pkgRoot) {
  let entries;
  try {
    entries = readdirSync(pkgRoot);
  } catch {
    return [];
  }
  const files = [];
  for (const name of entries.sort(compareText)) {
    if (!LICENSE_FILE.test(name)) continue;
    const full = join(pkgRoot, name);
    try {
      const real = realpathSync(full);
      if (!isInside(pkgRoot, real) || !statSync(real).isFile()) continue;
      files.push({ name, path: real });
    } catch {
      // Skip unreadable or dangling license paths.
    }
  }
  return files;
}

function readLicenseText(path) {
  const text = readFileSync(path, 'utf8').replace(/^\uFEFF/, '').replaceAll('\r\n', '\n').replaceAll('\r', '\n');
  return text.endsWith('\n') ? text : `${text}\n`;
}

function fenceFor(text) {
  let longest = 2;
  for (const match of text.matchAll(/`+/g)) {
    longest = Math.max(longest, match[0].length);
  }
  return '`'.repeat(Math.max(3, longest + 1));
}

function collectPackages(rootPkg) {
  const packages = new Map();
  const queued = new Set();
  const queue = dependencyEntries(rootPkg).map((entry) => ({ ...entry, fromDir: ROOT }));

  while (queue.length) {
    const current = queue.shift();
    if (!current) break;
    const { name, fromDir, optional } = current;
    if (!isSafePackageName(name)) {
      if (!optional) warn(`warning: skipped unsafe dependency name ${JSON.stringify(name)}`);
      continue;
    }
    const pkgRoot = resolvePackageRoot(name, fromDir);
    if (!pkgRoot) {
      if (!optional) warn(`warning: missing production dependency ${name}`);
      continue;
    }
    if (queued.has(pkgRoot)) continue;
    queued.add(pkgRoot);

    let pkg;
    try {
      pkg = readJson(join(pkgRoot, 'package.json'));
    } catch {
      warn(`warning: unreadable package.json for ${name}`);
      continue;
    }

    const pkgName = typeof pkg.name === 'string' && pkg.name ? pkg.name : name;
    const version = typeof pkg.version === 'string' && pkg.version ? pkg.version : '0.0.0';
    const license = licenseId(pkg);
    const licenseFiles = [];
    for (const file of listLicenseFiles(pkgRoot)) {
      try {
        licenseFiles.push({ name: file.name, text: readLicenseText(file.path) });
      } catch {
        warn(`warning: unreadable license file ${file.name} for ${pkgName}@${version}`);
      }
    }
    if (!licenseFiles.length && pkgName === 'abstract-logging' && version === '2.0.1') {
      licenseFiles.push({ name:'LICENSE', text:readLicenseText(join(ROOT, 'scripts/licenses/abstract-logging.txt')) });
    }
    if (!licenseFiles.length) {
      warn(`warning: no license file for ${pkgName}@${version}; using SPDX ${license}`);
    }

    packages.set(pkgRoot, { name: pkgName, version, license, licenseFiles });
    for (const dep of dependencyEntries(pkg)) {
      queue.push({ ...dep, fromDir: pkgRoot });
    }
  }

  const unique = new Map();
  const ordered = [...packages.values()].sort(
    (a, b) => compareText(a.name, b.name) || compareText(a.version, b.version),
  );
  for (const pkg of ordered) {
    const id = `${pkg.name}@${pkg.version}`;
    if (!unique.has(id)) unique.set(id, pkg);
  }
  return [...unique.values()];
}

function renderNotices(packages) {
  const lines = [
    '# Third-party notices',
    '',
    'Runtime npm dependency licenses for this application.',
    '',
    'Tauri native licenses and Node.js licenses are included separately.',
    '',
  ];

  for (const pkg of packages) {
    lines.push(`## ${escapeHtml(pkg.name)} ${escapeHtml(pkg.version)}`, '');
    lines.push(`License: ${escapeHtml(pkg.license)}`, '');
    if (!pkg.licenseFiles.length) {
      lines.push(`License file not found. SPDX: ${escapeHtml(pkg.license)}`, '');
      continue;
    }
    const many = pkg.licenseFiles.length > 1;
    for (const file of pkg.licenseFiles) {
      if (many) lines.push(`### ${escapeHtml(file.name)}`, '');
      const fence = fenceFor(file.text);
      lines.push(fence, file.text.replace(/\n$/, ''), fence, '');
    }
  }

  return `${lines.join('\n').replace(/\n+$/, '')}\n`;
}

function main() {
  const manifestPath = join(ROOT, 'package.json');
  if (!existsSync(manifestPath)) fail('error: package.json not found in the current directory');
  let rootPkg;
  try {
    rootPkg = readJson(manifestPath);
  } catch {
    fail('error: unable to read package.json');
  }
  process.stdout.write(renderNotices(collectPackages(rootPkg)));
  const icons = readFileSync(join(ROOT, 'apps/web/src/provider-icons.LICENSE'), 'utf8');
  process.stdout.write('\n## Provider icons\n\n' + icons.trim() + '\n');
}

main();
