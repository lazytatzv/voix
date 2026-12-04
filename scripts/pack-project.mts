/**
 * Pack a Voix project into a portable bundle.
 *
 * Usage:
 *   pnpm tsx scripts/pack-project.mts <project.voix.yaml> <outDir> [--include-output <mp4>]
 *
 * What it does:
 *  - copies every referenced asset (images / audio / fonts) into <outDir>/assets
 *  - rewrites all paths in the YAML to be relative (assets/…)
 *  - bundles the project fonts so another PC renders identically
 *  - emits render.sh (draft + final) and README.md (human & AI friendly)
 *
 * The bundle is self-contained: another machine (or another AI) can re-render,
 * keep editing the YAML by hand, or open it in the Voix GUI.
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import YAML from 'yaml';

const log = (message: string): void => console.log(`[voix-pack] ${message}`);

const REPO_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const ASSET_EXTS = /\.(png|jpe?g|webp|gif|mp3|wav|m4a|ogg|flac|ttf|otf)$/i;
const FONT_EXTS = /\.(ttf|otf)$/i;
/** PNGs above this size are candidates for WebP re-encode (tachie, art plates). */
const MINIFY_THRESHOLD = 256 * 1024;

function expandHome(p: string): string {
  if (p === '~') return os.homedir();
  if (p.startsWith('~/')) return path.join(os.homedir(), p.slice(2));
  return p;
}

function parseArgs(argv: string[]) {
  const opts: {
    project: string;
    outDir: string;
    includeOutput?: string;
    archive?: boolean;
    minify?: boolean;
  } = { project: '', outDir: '' };
  const rest: string[] = [];
  for (const arg of argv) {
    if (arg.startsWith('--include-output=')) opts.includeOutput = arg.split('=').slice(1).join('=');
    else if (arg === '--archive') opts.archive = true;
    else if (arg === '--minify-assets') opts.minify = true;
    else rest.push(arg);
  }
  opts.project = rest[0] || '';
  opts.outDir = rest[1] || '';
  return opts;
}

/** Collect and rewrite asset paths found anywhere in the parsed project. */
function collectAndRewrite(node: unknown, outDir: string, copied: Map<string, string>): void {
  if (Array.isArray(node)) {
    node.forEach((entry) => collectAndRewrite(entry, outDir, copied));
    return;
  }
  if (!node || typeof node !== 'object') return;
  const record = node as Record<string, unknown>;
  for (const [key, value] of Object.entries(record)) {
    if (typeof value === 'string' && value !== '' && !value.startsWith('data:')) {
      const expanded = expandHome(value);
      if (
        ASSET_EXTS.test(expanded) &&
        !expanded.startsWith('http') &&
        fs.existsSync(expanded) &&
        fs.statSync(expanded).isFile()
      ) {
        const existing = copied.get(expanded);
        if (existing) {
          record[key] = existing;
          continue;
        }
        const assetsDir = path.join(outDir, 'assets');
        fs.mkdirSync(assetsDir, { recursive: true });
        // Keep a recognizable name; disambiguate collisions with a counter.
        let name = path.basename(expanded);
        let target = path.join(assetsDir, name);
        let counter = 1;
        while (fs.existsSync(target) && fs.realpathSync(target) !== fs.realpathSync(expanded)) {
          const ext = path.extname(name);
          name = `${path.basename(name, ext)}_${counter}${ext}`;
          target = path.join(assetsDir, name);
          counter += 1;
        }
        if (!fs.existsSync(target)) fs.copyFileSync(expanded, target);
        const rel = `assets/${name}`;
        copied.set(expanded, rel);
        record[key] = rel;
        continue;
      }
    }
    if (value && typeof value === 'object') collectAndRewrite(value, outDir, copied);
  }
}

/**
 * Re-encode large PNG assets to WebP and return a rel->rel rename map.
 * WebP keeps full alpha (tachie need it) and typically saves 40-70% on
 * illustrated art. Only replaces the original when the result is at least
 * 15% smaller; otherwise the PNG is kept.
 */
function minifyAssets(outDir: string): Map<string, string> {
  const renames = new Map<string, string>();
  const assetsDir = path.join(outDir, 'assets');
  if (!fs.existsSync(assetsDir)) return renames;
  let saved = 0;
  for (const file of fs.readdirSync(assetsDir)) {
    if (!/\.png$/i.test(file)) continue;
    const src = path.join(assetsDir, file);
    const stat = fs.statSync(src);
    if (stat.size < MINIFY_THRESHOLD) continue;
    const dst = path.join(assetsDir, `${path.basename(file, '.png')}.webp`);
    const res = spawnSync(
      'ffmpeg',
      ['-y', '-i', src, '-quality', '90', '-compression_level', '6', dst],
      { stdio: 'pipe' }
    );
    if (res.status !== 0 || !fs.existsSync(dst)) {
      log(`  minify failed, keeping PNG: ${file}`);
      continue;
    }
    const webpSize = fs.statSync(dst).size;
    if (webpSize > stat.size * 0.85) {
      fs.rmSync(dst);
      continue; // not worth it
    }
    saved += stat.size - webpSize;
    fs.rmSync(src);
    const from = `assets/${file}`;
    const to = `assets/${path.basename(file, '.png')}.webp`;
    renames.set(from, to);
  }
  if (renames.size > 0) {
    log(`Minified ${renames.size} PNGs -> WebP (saved ${(saved / 1024 / 1024).toFixed(1)} MB)`);
  } else {
    log('No PNG large enough to benefit from WebP re-encode');
  }
  return renames;
}

/** Rewrite asset references inside the project tree after minification. */
function applyRenames(node: unknown, renames: Map<string, string>): void {
  if (!renames.size) return;
  if (Array.isArray(node)) {
    node.forEach((entry) => applyRenames(entry, renames));
    return;
  }
  if (!node || typeof node !== 'object') return;
  const record = node as Record<string, unknown>;
  for (const [key, value] of Object.entries(record)) {
    if (typeof value === 'string' && renames.has(value)) record[key] = renames.get(value)!;
    else if (value && typeof value === 'object') applyRenames(value, renames);
  }
}

/** tar.gz the bundle into a single file next to it; returns the archive path. */
function archiveBundle(outDir: string): string {
  const parent = path.dirname(outDir);
  const base = path.basename(outDir);
  const archive = path.join(parent, `${base}.tar.gz`);
  const res = spawnSync('tar', ['-czf', archive, '-C', parent, base], { stdio: 'pipe' });
  if (res.status !== 0) throw new Error(`tar failed: ${res.stderr?.toString()}`);
  const size = fs.statSync(archive).size;
  log(`Archive: ${archive} (${(size / 1024 / 1024).toFixed(1)} MB)`);
  return archive;
}

const RENDER_SH = `#!/usr/bin/env bash
# Re-render this project. Requires: node 20+, pnpm, and the Voix repo.
# AquesTalk voices need the synth CLI; point VOIX_AQUESTALK_DIR at it (default ~/yukkurier).
set -euo pipefail
cd "$(dirname "$0")"

VOIX_REPO="\${VOIX_REPO:-$HOME/myymm}"
VOIX_AQUESTALK_DIR="\${VOIX_AQUESTALK_DIR:-$HOME/yukkurier}" \\
VOIX_FONTS_DIR="$PWD/fonts" \\
pnpm --dir "$VOIX_REPO" render:headless project.voix.yaml final.mp4 \\
  --overlay-fps=60 --crf=18 --preset=slow --srt-name=subs --chapters --thumbnail=5

# Fast check render (seconds instead of minutes):
#   VOIX_FONTS_DIR=$PWD/fonts pnpm --dir "$VOIX_REPO" render:headless project.voix.yaml draft.mp4 --preset=veryfast --crf=25 --srt-name=subs
`;

const README_MD = `# Voix project bundle

Self-contained Voix video project. The YAML is the single source of truth —
humans and AI both edit it directly, then re-render.

## Layout
- \`project.voix.yaml\` — timeline, characters, subtitles (all paths relative)
- \`assets/\` — images, audio, SE referenced by the YAML
- \`fonts/\` — hand-lettering fonts (set \`VOIX_FONTS_DIR\` to this dir)
- \`render.sh\` — one-command re-render (final quality)

## Re-render
\`\`\`bash
./render.sh
# quick draft:
VOIX_FONTS_DIR=$PWD/fonts pnpm --dir ~/myymm render:headless project.voix.yaml draft.mp4 --preset=veryfast --crf=25
\`\`\`

## Editing
- **Human**: open \`project.voix.yaml\` in the Voix GUI (File > Open), or edit YAML directly.
- **AI**: edit the YAML text. Voices are \`type: voice\` items (text + character +
  \`ttsVoice\` like f1/f2); speech is synthesized at render time, so no audio files
  are needed. Timing: item \`startTime/duration\` are seconds. Preview a single
  frame with \`--still=SEC\` before a full render.

## TTS
Characters use \`ttsProviderId: aquestalk\` (offline yukkuri voices) via
\`synth.mjs\` — point \`VOIX_AQUESTALK_DIR\` at the directory containing it.
Switching to VOICEVOX: change \`ttsProviderId\` and \`speakerId\`.

## Sharing / GitHub
Illustrated tachie PNGs are large and barely compress further inside tar.gz.
Options, lightest first:
1. Re-pack with \`--minify-assets\` — big PNGs are re-encoded to WebP
   (alpha preserved, quality 90). Typically 40-70% smaller with no visible loss.
2. Git LFS: track \`*.png\` \`*.mp3\` \`*.mp4\` \`*.tar.gz\` (\`git lfs track\`).
   Free tier: 1 GB storage / 1 GB month bandwidth.
3. GitHub Releases: attach the \`--archive\` tar.gz to a release.
   Release assets don't count against LFS quota and handle 2 GB per file.
`;

function main(): void {
  const opts = parseArgs(process.argv.slice(2));
  if (!opts.project || !opts.outDir) {
    console.error(
      'Usage: tsx scripts/pack-project.mts <project.voix.yaml> <outDir> [--include-output=final.mp4] [--minify-assets] [--archive]'
    );
    process.exit(1);
  }
  const projectPath = path.resolve(expandHome(opts.project));
  const outDir = path.resolve(expandHome(opts.outDir));
  const raw = fs.readFileSync(projectPath, 'utf8');
  const project = YAML.parse(raw);
  if (!project || typeof project !== 'object') throw new Error('Not a valid project YAML');

  fs.mkdirSync(outDir, { recursive: true });
  const copied = new Map<string, string>();
  collectAndRewrite(project, outDir, copied);

  // Optional: shrink big PNG art to WebP before the YAML is written.
  if (opts.minify) applyRenames(project, minifyAssets(outDir));

  // Bundle project fonts.
  const fontsDir = path.join(REPO_ROOT, 'scripts', 'fonts');
  if (fs.existsSync(fontsDir)) {
    fs.mkdirSync(path.join(outDir, 'fonts'), { recursive: true });
    for (const file of fs.readdirSync(fontsDir)) {
      if (FONT_EXTS.test(file)) fs.copyFileSync(path.join(fontsDir, file), path.join(outDir, 'fonts', file));
    }
  }

  fs.writeFileSync(path.join(outDir, 'project.voix.yaml'), YAML.stringify(project));
  fs.writeFileSync(path.join(outDir, 'render.sh'), RENDER_SH, { mode: 0o755 });
  fs.writeFileSync(path.join(outDir, 'README.md'), README_MD);

  // Optionally include the rendered video plus its sibling artifacts.
  if (opts.includeOutput) {
    const mp4 = path.resolve(expandHome(opts.includeOutput));
    if (fs.existsSync(mp4)) fs.copyFileSync(mp4, path.join(outDir, path.basename(mp4)));
    const dir = path.dirname(mp4);
    const base = path.basename(mp4, path.extname(mp4));
    for (const [suffix, target] of [
      ['.srt', 'subs.srt'],
      ['_chapters.txt', 'chapters.txt'],
      ['_thumbnail.png', 'thumbnail.png'],
    ]) {
      const candidate = path.join(dir, base + suffix);
      if (fs.existsSync(candidate)) fs.copyFileSync(candidate, path.join(outDir, target));
    }
  }

  log(`Packed ${copied.size} assets -> ${outDir}`);
  log(`  project.voix.yaml  render.sh  README.md  fonts/  assets/`);

  if (opts.archive) {
    const archive = archiveBundle(outDir);
    log('For GitHub: prefer Git LFS for *.mp4 and *.tar.gz, or share the');
    log('archive via release attachments (no LFS quota used for releases).');
  }
}

main();
