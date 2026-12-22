#!/usr/bin/env node
/**
 * Generate compact Markdown license notices for native Rust dependencies.
 * Reads cargo metadata for the desktop crate and prints notices to stdout.
 */

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const CARGO_MAX_BUFFER = 100 * 1024 * 1024;
const TARGET_PLATFORM = process.platform === 'win32' ? 'x86_64-pc-windows-msvc' : 'x86_64-unknown-linux-gnu';
const MANIFEST_RELATIVE = 'apps/desktop/Cargo.toml';
const LICENSE_DIR_NAMES = ['licenses', 'license', 'LICENSES'];

/**
 * @typedef {{ kind: string | null, target: string | null }} DepKind
 * @typedef {{ name: string, pkg: string, dep_kinds?: DepKind[] }} NodeDep
 * @typedef {{ id: string, deps: NodeDep[] }} ResolveNode
 * @typedef {{
 *   id: string,
 *   name: string,
 *   version: string,
 *   license: string | null,
 *   license_file: string | null,
 *   manifest_path: string,
 * }} CargoPackage
 * @typedef {{
 *   packages: CargoPackage[],
 *   resolve: { root: string | null, nodes: ResolveNode[] } | null,
 * }} CargoMetadata
 * @typedef {{ name: string, path: string, kind: 'license' | 'aux' }} LocalFile
 * @typedef {{
 *   name: string,
 *   version: string,
 *   spdx: string | null,
 *   files: { name: string, body: string, hash: string }[],
 *   missingLicense: boolean,
 * }} NoticePackage
 */

const scriptDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(scriptDir, '..');

main();

function main() {
  const metadata = loadMetadata();
  const packages = collectNoticePackages(metadata);
  const markdown = renderMarkdown(packages);
  process.stdout.write(markdown);
}

/**
 * @returns {CargoMetadata}
 */
function loadMetadata() {
  const stdout = execFileSync(
    'cargo',
    [
      'metadata',
      '--format-version',
      '1',
      '--offline',
      '--locked',
      '--filter-platform',
      TARGET_PLATFORM,
      '--manifest-path',
      MANIFEST_RELATIVE,
    ],
    {
      cwd: repoRoot,
      encoding: 'utf8',
      maxBuffer: CARGO_MAX_BUFFER,
      stdio: ['ignore', 'pipe', 'inherit'],
    },
  );
  return parseMetadata(JSON.parse(stdout));
}

/**
 * @param {unknown} value
 * @returns {CargoMetadata}
 */
function parseMetadata(value) {
  if (!isRecord(value) || !Array.isArray(value.packages)) {
    throw new Error('cargo metadata: missing packages');
  }
  if (!isRecord(value.resolve) || !Array.isArray(value.resolve.nodes)) {
    throw new Error('cargo metadata: missing resolve graph');
  }

  /** @type {CargoPackage[]} */
  const packages = [];
  for (const item of value.packages) {
    if (!isRecord(item)) continue;
    if (
      typeof item.id !== 'string' ||
      typeof item.name !== 'string' ||
      typeof item.version !== 'string' ||
      typeof item.manifest_path !== 'string'
    ) {
      continue;
    }
    packages.push({
      id: item.id,
      name: item.name,
      version: item.version,
      license: typeof item.license === 'string' ? item.license : null,
      license_file: typeof item.license_file === 'string' ? item.license_file : null,
      manifest_path: item.manifest_path,
    });
  }

  /** @type {ResolveNode[]} */
  const nodes = [];
  for (const item of value.resolve.nodes) {
    if (!isRecord(item) || typeof item.id !== 'string' || !Array.isArray(item.deps)) {
      continue;
    }
    /** @type {NodeDep[]} */
    const deps = [];
    for (const dep of item.deps) {
      if (!isRecord(dep) || typeof dep.pkg !== 'string') continue;
      /** @type {DepKind[] | undefined} */
      let depKinds;
      if (Array.isArray(dep.dep_kinds)) {
        depKinds = [];
        for (const kind of dep.dep_kinds) {
          if (!isRecord(kind)) continue;
          depKinds.push({
            kind: typeof kind.kind === 'string' ? kind.kind : null,
            target: typeof kind.target === 'string' ? kind.target : null,
          });
        }
      }
      deps.push({
        name: typeof dep.name === 'string' ? dep.name : dep.pkg,
        pkg: dep.pkg,
        dep_kinds: depKinds,
      });
    }
    nodes.push({ id: item.id, deps });
  }

  return {
    packages,
    resolve: {
      root: typeof value.resolve.root === 'string' ? value.resolve.root : null,
      nodes,
    },
  };
}

/**
 * @param {CargoMetadata} metadata
 * @returns {NoticePackage[]}
 */
function collectNoticePackages(metadata) {
  const packagesById = new Map(metadata.packages.map((pkg) => [pkg.id, pkg]));
  const reachableIds = collectReachableDependencyIds(metadata);
  /** @type {NoticePackage[]} */
  const notices = [];

  for (const id of reachableIds) {
    const pkg = packagesById.get(id);
    if (!pkg) continue;
    notices.push(buildNoticePackage(pkg));
  }

  notices.sort(compareNoticePackages);
  return notices;
}

/**
 * Reachable run and build dependencies, excluding the root crate and dev-only edges.
 * @param {CargoMetadata} metadata
 * @returns {Set<string>}
 */
function collectReachableDependencyIds(metadata) {
  const resolveGraph = metadata.resolve;
  if (!resolveGraph) {
    throw new Error('cargo metadata: missing resolve graph');
  }

  const nodesById = new Map(resolveGraph.nodes.map((node) => [node.id, node]));
  const rootId = findRootId(metadata);
  if (!rootId) {
    throw new Error('cargo metadata: could not determine root package');
  }

  /** @type {Set<string>} */
  const reachable = new Set();
  /** @type {Set<string>} */
  const visited = new Set([rootId]);
  /** @type {string[]} */
  const stack = [rootId];

  while (stack.length > 0) {
    const id = stack.pop();
    if (!id) continue;
    const node = nodesById.get(id);
    if (!node) continue;

    for (const dep of node.deps) {
      if (!isRunOrBuildDep(dep)) continue;
      if (visited.has(dep.pkg)) continue;
      visited.add(dep.pkg);
      reachable.add(dep.pkg);
      stack.push(dep.pkg);
    }
  }

  return reachable;
}

/**
 * @param {CargoMetadata} metadata
 * @returns {string | null}
 */
function findRootId(metadata) {
  if (metadata.resolve?.root) return metadata.resolve.root;
  const manifestAbs = resolve(repoRoot, MANIFEST_RELATIVE);
  const match = metadata.packages.find((pkg) => resolve(pkg.manifest_path) === manifestAbs);
  return match ? match.id : null;
}

/**
 * @param {NodeDep} dep
 * @returns {boolean}
 */
function isRunOrBuildDep(dep) {
  const kinds = dep.dep_kinds;
  if (!kinds || kinds.length === 0) return true;
  return kinds.some((entry) => entry.kind === null || entry.kind === 'build');
}

/**
 * @param {CargoPackage} pkg
 * @returns {NoticePackage}
 */
function buildNoticePackage(pkg) {
  const localFiles = selectLocalFiles(pkg);
  /** @type {{ name: string, body: string, hash: string }[]} */
  const files = [];
  let hasLicenseFile = false;

  for (const file of localFiles) {
    const body = readLocalText(file.path);
    if (body === null) {
      warn(`unreadable local file for ${pkg.name} ${pkg.version}: ${file.name}`);
      continue;
    }
    if (file.kind === 'license') hasLicenseFile = true;
    files.push({
      name: file.name,
      body,
      hash: hashBody(body),
    });
  }

  // Some crates publish a workspace-level license only in their upstream repository.
  const source = new Map([
    ['selectors@0.41.0', 'selectors'],
    ['libappindicator-sys@0.10.0', 'libappindicator-sys'],
    ['alloc-stdlib@0.3.0', 'alloc-stdlib'],
    ['dlopen2@0.8.2', 'dlopen2'],
    ['dlopen2_derive@0.4.3', 'dlopen2'],
    ['webview2-com@0.39.1', 'webview2-rs'],
    ['webview2-com-sys@0.39.1', 'webview2-rs'],
    ['webview2-com-macros@0.8.1', 'webview2-rs'],
  ]).get(pkg.name + '@' + pkg.version);
  if (!hasLicenseFile && source) {
    const body = readLocalText(join(dirname(fileURLToPath(import.meta.url)), 'licenses', source + '.txt'));
    if (!body) throw new Error('Missing notice for ' + pkg.name);
    files.push({ name:'LICENSE', body, hash:hashBody(body) });
    hasLicenseFile = true;
  }
  const missingLicense = !hasLicenseFile;
  if (missingLicense) {
    const spdxNote = pkg.license ? pkg.license : 'none';
    warn(`no local license file for ${pkg.name} ${pkg.version} (SPDX: ${spdxNote})`);
  }

  return {
    name: pkg.name,
    version: pkg.version,
    spdx: pkg.license,
    files,
    missingLicense,
  };
}

/**
 * @param {CargoPackage} pkg
 * @returns {LocalFile[]}
 */
function selectLocalFiles(pkg) {
  const discovered = discoverLocalFiles(pkg);
  const dualMitApache = isDualMitOrApache(pkg.license);
  const mitFiles = discovered.filter((file) => file.kind === 'license' && isMitLicenseFile(file));
  const mitFound = mitFiles.length > 0;

  /** @type {LocalFile[]} */
  const selected = [];
  for (const file of discovered) {
    if (file.kind === 'aux') {
      selected.push(file);
      continue;
    }
    if (dualMitApache && mitFound) {
      if (isMitLicenseFile(file)) selected.push(file);
      continue;
    }
    selected.push(file);
  }

  selected.sort((a, b) => compareStrings(a.name, b.name));
  return selected;
}

/**
 * @param {CargoPackage} pkg
 * @returns {LocalFile[]}
 */
function discoverLocalFiles(pkg) {
  const packageDir = dirname(pkg.manifest_path);
  /** @type {Map<string, LocalFile>} */
  const byPath = new Map();

  /**
   * @param {string} absPath
   * @param {string} displayName
   */
  const addFile = (absPath, displayName) => {
    if (byPath.has(absPath)) return;
    if (!isRegularFile(absPath)) return;
    const base = basename(displayName);
    byPath.set(absPath, {
      name: displayName,
      path: absPath,
      kind: isAuxiliaryName(base) ? 'aux' : 'license',
    });
  };

  if (pkg.license_file) {
    const abs = isAbsolute(pkg.license_file)
      ? pkg.license_file
      : join(packageDir, pkg.license_file);
    addFile(abs, safeDisplayName(pkg.license_file));
  }

  for (const entry of listDir(packageDir)) {
    if (!entry.isFile()) continue;
    if (!isLicenseOrAuxName(entry.name)) continue;
    addFile(join(packageDir, entry.name), entry.name);
  }

  for (const dirName of LICENSE_DIR_NAMES) {
    const subdir = join(packageDir, dirName);
    for (const entry of listDir(subdir)) {
      if (!entry.isFile()) continue;
      if (!isProbablyTextLicenseName(entry.name)) continue;
      addFile(join(subdir, entry.name), `${dirName}/${entry.name}`);
    }
  }

  return [...byPath.values()];
}

/**
 * Prefer MIT when the crate is dual MIT OR Apache-2.0 and a MIT file is present.
 * @param {string | null} spdx
 * @returns {boolean}
 */
function isDualMitOrApache(spdx) {
  if (!spdx) return false;
  const normalized = spdx.replace(/\s+/g, ' ').trim();
  const hasMit = /\bMIT\b/i.test(normalized);
  const hasApache = /\bApache-2\.0\b/i.test(normalized);
  const hasOr = /\bOR\b/i.test(normalized) || normalized.includes('/');
  const hasAnd = /\bAND\b/i.test(normalized);
  return hasMit && hasApache && hasOr && !hasAnd;
}

/**
 * @param {LocalFile} file
 * @returns {boolean}
 */
function isMitLicenseFile(file) {
  if (isMitFileName(file.name)) return true;
  if (isApacheFileName(file.name)) return false;
  const body = readLocalText(file.path);
  return body !== null && looksLikeMit(body) && !looksLikeApache(body);
}

/**
 * @param {string} name
 * @returns {boolean}
 */
function isMitFileName(name) {
  return /(^|[._/-])mit([._-]|$)/i.test(name);
}

/**
 * @param {string} name
 * @returns {boolean}
 */
function isApacheFileName(name) {
  return /apache/i.test(name);
}

/**
 * @param {string} text
 * @returns {boolean}
 */
function looksLikeMit(text) {
  const head = text.slice(0, 800).toLowerCase();
  return (
    head.includes('permission is hereby granted, free of charge') ||
    head.includes('mit license')
  );
}

/**
 * @param {string} text
 * @returns {boolean}
 */
function looksLikeApache(text) {
  const head = text.slice(0, 1200).toLowerCase();
  return head.includes('apache license') && head.includes('version 2.0');
}

/**
 * @param {string} name
 * @returns {boolean}
 */
function isLicenseOrAuxName(name) {
  if (isAuxiliaryName(name)) return true;
  const lower = name.toLowerCase();
  if (/\.(rs|js|mjs|cjs|ts|json|toml|lock|png|jpg|jpeg|gif|svg|woff2?)$/i.test(lower)) {
    return false;
  }
  return (
    lower.includes('license') ||
    lower.includes('licence') ||
    lower.includes('copying') ||
    lower.includes('unlicense') ||
    lower === 'mit' ||
    lower === 'mit.txt' ||
    lower === 'apache-2.0' ||
    lower === 'apache-2.0.txt'
  );
}

/**
 * @param {string} name
 * @returns {boolean}
 */
function isAuxiliaryName(name) {
  const lower = name.toLowerCase();
  return (
    lower === 'notice' ||
    lower.startsWith('notice.') ||
    lower.startsWith('notice-') ||
    lower === 'copyright' ||
    lower.startsWith('copyright.') ||
    lower.startsWith('copyright-')
  );
}

/**
 * @param {string} name
 * @returns {boolean}
 */
function isProbablyTextLicenseName(name) {
  if (name.startsWith('.')) return false;
  return !/\.(rs|js|mjs|cjs|ts|json|toml|lock|png|jpg|jpeg|gif|svg|woff2?|a|so|dylib)$/i.test(
    name,
  );
}

/**
 * @param {string} licenseFile
 * @returns {string}
 */
function safeDisplayName(licenseFile) {
  const normalized = licenseFile.replace(/\\/g, '/');
  const parts = normalized.split('/').filter((part) => part && part !== '.' && part !== '..');
  if (parts.length === 0) return 'LICENSE';
  if (parts.length === 1) return parts[0];
  return parts.slice(-2).join('/');
}

/**
 * @param {string} dir
 * @returns {import('node:fs').Dirent[]}
 */
function listDir(dir) {
  try {
    return readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

/**
 * @param {string} path
 * @returns {boolean}
 */
function isRegularFile(path) {
  try {
    return existsSync(path) && statSync(path).isFile();
  } catch {
    return false;
  }
}

/**
 * @param {string} path
 * @returns {string | null}
 */
function readLocalText(path) {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return null;
  }
}

/**
 * @param {string} body
 * @returns {string}
 */
function hashBody(body) {
  return createHash('sha256').update(body, 'utf8').digest('hex');
}

/**
 * @param {NoticePackage[]} packages
 * @returns {string}
 */
function renderMarkdown(packages) {
  /** @type {string[]} */
  const lines = ['# Native dependency notices', ''];

  if (packages.length === 0) {
    lines.push('No native dependencies were found.', '');
    return lines.join('\n');
  }

  /** @type {Map<string, { owner: string, file: string }>} */
  const firstSeen = new Map();

  for (const pkg of packages) {
    const title = `${escapeMarkdown(pkg.name)} ${escapeMarkdown(pkg.version)}`;
    lines.push(`## ${title}`, '');
    lines.push(`SPDX: ${pkg.spdx ? escapeMarkdown(pkg.spdx) : 'unspecified'}`, '');

    if (pkg.missingLicense) {
      if (pkg.spdx) {
        lines.push(
          `No local license file was found. Crate metadata declares SPDX: ${escapeMarkdown(pkg.spdx)}.`,
          '',
        );
      } else {
        lines.push('No local license file was found. Crate metadata does not declare an SPDX license.', '');
      }
    }

    for (const file of pkg.files) {
      lines.push(`### ${escapeMarkdown(file.name)}`, '');
      const seen = firstSeen.get(file.hash);
      if (seen) {
        lines.push(
          `Identical to the text listed under ${escapeMarkdown(seen.owner)} (${escapeMarkdown(seen.file)}).`,
          '',
        );
        continue;
      }
      firstSeen.set(file.hash, { owner: `${pkg.name} ${pkg.version}`, file: file.name });
      const fence = fenceFor(file.body);
      lines.push(`${fence}text`);
      lines.push(file.body.replace(/\n$/, ''));
      lines.push(fence, '');
    }
  }

  return `${lines.join('\n').replace(/\n+$/, '')}\n`;
}

/**
 * @param {string} text
 * @returns {string}
 */
function fenceFor(text) {
  let longest = 0;
  const matches = text.match(/`+/g);
  if (matches) {
    for (const run of matches) {
      if (run.length > longest) longest = run.length;
    }
  }
  return '`'.repeat(Math.max(3, longest + 1));
}

/**
 * Escape HTML and characters that would break inline Markdown.
 * @param {string} value
 * @returns {string}
 */
function escapeMarkdown(value) {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\\/g, '\\\\')
    .replace(/`/g, '\\`')
    .replace(/\r?\n/g, ' ');
}

/**
 * @param {NoticePackage} a
 * @param {NoticePackage} b
 * @returns {number}
 */
function compareNoticePackages(a, b) {
  const byName = compareStrings(a.name, b.name);
  if (byName !== 0) return byName;
  return compareStrings(a.version, b.version);
}

/**
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
function compareStrings(a, b) {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isRecord(value) {
  return typeof value === 'object' && value !== null;
}

/**
 * @param {string} message
 */
function warn(message) {
  process.stderr.write(`native-notices: ${message}\n`);
}
