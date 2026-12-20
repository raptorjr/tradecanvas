#!/usr/bin/env node
// Fork only (raptorjr/tradecanvas): publishes this fork's commons, core and
// chart under the owner's own npm scope, so RR Metrics can install an exact
// fork commit from npm instead of a pkg.pr.new preview.
//
// It never touches the upstream @tradecanvas packages. The published copies
// are deliberately quiet: no keywords, a short README pointing to the real
// package, and the MIT notice the licence requires.
//
//   node scripts/fork-publish.mjs pack <outDir>        build first (pnpm build)
//   node scripts/fork-publish.mjs publish <outDir> [--dry-run] [--provenance]
//
// pack runs pnpm (and so the workspace's own code) and has no right to
// publish; publish installs and builds nothing, it only uploads the tarballs.
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const SCOPE = '@raptorjr';
const FORK = 'raptorjr/tradecanvas';
// Dependency order: each package is published after the ones it pins.
const PACKAGES = [
  { dir: 'commons', name: 'commons' },
  { dir: 'core', name: 'core' },
  { dir: 'library', name: 'chart' },
];
// npm's package overview is cached and can say "not found" for minutes
// after a first publish, so readiness is read from the exact version.
const REGISTRY = 'https://registry.npmjs.org';
const LIVE_WAIT_MS = 10000;
const LIVE_TRIES = 60;

// FORK_ROOT lets the workflow pack another checkout (an exact commit that
// may predate this script) while running this script from main.
const root = resolve(process.env.FORK_ROOT || resolve(import.meta.dirname, '..'));
const run = (cmd, args, cwd = root) => execFileSync(cmd, args, { cwd, stdio: ['ignore', 'pipe', 'inherit'] }).toString().trim();
const forkName = (name) => `${SCOPE}/tradecanvas-${name}`;
const upstreamName = (name) => `@tradecanvas/${name}`;

// One version for all three: the chart's version plus the fork commit, so
// the installed version says exactly which commit it is.
export function forkVersion(chartVersion, sha) {
  if (!/^\d+\.\d+\.\d+$/.test(chartVersion) || !/^[0-9a-f]{7,40}$/.test(sha)) throw new Error('Unexpected version or commit');
  return `${chartVersion}-rr.${sha.slice(0, 7)}`;
}

// The packed package.json, renamed and made quiet. Links to the other two
// packages become npm aliases, so `import '@tradecanvas/core'` keeps working.
export function forkManifest(pkg, name, dir, version) {
  const out = { ...pkg };
  for (const key of ['keywords', 'funding', 'homepage', 'bugs']) delete out[key];
  out.name = forkName(name);
  out.version = version;
  out.description = `Build of the ${FORK} fork for RR Metrics. Not for general use: use ${upstreamName(name)}. Based on TradeCanvas (MIT).`;
  out.repository = { type: 'git', url: `git+https://github.com/${FORK}.git`, directory: `packages/${dir}` };
  for (const field of ['dependencies', 'peerDependencies', 'optionalDependencies']) {
    if (!out[field]) continue;
    out[field] = Object.fromEntries(Object.entries(out[field]).map(([dep, spec]) => {
      const sibling = PACKAGES.find((p) => upstreamName(p.name) === dep);
      if (sibling) return [dep, `npm:${forkName(sibling.name)}@${version}`];
      if (dep.startsWith('@tradecanvas/')) throw new Error(`Unexpected TradeCanvas dependency ${dep}`);
      return [dep, spec];
    }));
  }
  return out;
}

export function forkReadme(name) {
  return `# ${forkName(name)}\n\nA build of [${FORK}](https://github.com/${FORK}), a fork of [TradeCanvas](https://github.com/bonguynvan/tradecanvas) used by RR Metrics. It is not maintained for general use and is not affiliated with TradeCanvas.\n\nLooking for the chart library? Use [${upstreamName(name)}](https://www.npmjs.com/package/${upstreamName(name)}).\n\nMIT licensed, copyright TradeCanvas Contributors. See LICENSE.\n`;
}

function pack(outDir) {
  const out = resolve(outDir);
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  const sha = run('git', ['rev-parse', 'HEAD']);
  const chart = JSON.parse(readFileSync(join(root, 'packages/library/package.json'), 'utf8'));
  const version = forkVersion(chart.version, sha);
  const order = [];
  for (const { dir, name } of PACKAGES) {
    const work = join(out, '.work', name);
    mkdirSync(work, { recursive: true });
    // pnpm pack turns workspace:* into real versions, as a release does.
    run('pnpm', ['pack', '--pack-destination', work], join(root, 'packages', dir));
    const tgz = readdirSync(work).find((f) => f.endsWith('.tgz'));
    run('tar', ['-xzf', tgz], work);
    const pkgDir = join(work, 'package');
    const manifest = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8'));
    writeFileSync(join(pkgDir, 'package.json'), `${JSON.stringify(forkManifest(manifest, name, dir, version), null, 2)}\n`);
    writeFileSync(join(pkgDir, 'README.md'), forkReadme(name));
    copyFileSync(join(root, 'LICENSE'), join(pkgDir, 'LICENSE'));
    const file = run('npm', ['pack', '--silent', '--pack-destination', out], pkgDir).split('\n').at(-1);
    order.push({ name: forkName(name), file });
  }
  rmSync(join(out, '.work'), { recursive: true, force: true });
  writeFileSync(join(out, 'order.json'), `${JSON.stringify({ version, sha, packages: order }, null, 2)}\n`);
  process.stdout.write(`Packed ${version}: ${order.map((p) => p.file).join(', ')}\n`);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function published(name, version) {
  try {
    const res = await fetch(`${REGISTRY}/${name}/${encodeURIComponent(version)}`, { headers: { accept: 'application/json' } });
    return res.ok && (await res.json()).version === version;
  } catch { return false; }
}

async function publish(outDir, { dryRun, provenance }) {
  const out = resolve(outDir);
  const { version, packages } = JSON.parse(readFileSync(join(out, 'order.json'), 'utf8'));
  for (const { name, file } of packages) {
    if (!dryRun && await published(name, version)) { process.stdout.write(`${name}@${version} already on npm\n`); continue; }
    // A prerelease-looking version needs an explicit tag; these builds are the
    // only versions, so latest is the honest one.
    const args = ['publish', join(out, file), '--access', 'public', '--tag', 'latest'];
    if (provenance) args.push('--provenance');
    if (dryRun) args.push('--dry-run');
    run('npm', args);
    if (dryRun) continue;
    // The next package pins this one, so wait until npm serves it.
    let live = false;
    for (let i = 0; i < LIVE_TRIES && !live; i++) { await sleep(LIVE_WAIT_MS); live = await published(name, version); }
    if (!live) throw new Error(`${name}@${version} not visible on npm yet; run publish again to finish`);
    process.stdout.write(`Published ${name}@${version}\n`);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [mode, dir, ...flags] = process.argv.slice(2);
  if (!dir || !['pack', 'publish'].includes(mode)) {
    process.stderr.write('Usage: fork-publish.mjs pack|publish <outDir> [--dry-run] [--provenance]\n');
    process.exit(2);
  }
  if (mode === 'pack') pack(dir);
  else await publish(dir, { dryRun: flags.includes('--dry-run'), provenance: flags.includes('--provenance') });
}
