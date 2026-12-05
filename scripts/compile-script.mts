// Voix script compiler — TypeScript port of the Python build_dialogue.py
// frontend. Compiles a dialogue script YAML (+ preset/template) into a
// project YAML that the headless renderer (and the GUI) can open directly.
//
// Goal: one command, no Python dependency:
//   tsx scripts/compile-script.mts --script <work>_script.yaml \
//     --preset <name> --out <work>.voix.yaml
//
// Coverage (parity with build_dialogue.py as of 2026-12):
//   - preset/template loading + script block overrides (deep merge)
//   - cast resolution from characters/profiles.yaml + preset characters.yaml
//   - voice items with TTS measurement via the shared ttsSynth (same cache)
//   - pronunciation/ruby + highlight markup (reuses src/utils/pronunciation)
//   - subtitle presets/styles, per-line overrides, phrase cues
//   - react presets (burst/flash/SE/seText), telop presets (all 5 styles)
//   - art (image layouts, camera, blur, frame) + video art (PiP)
//   - section components: card / steps / quiz
//   - intro/outro/summary content, section labels, chapter rail
//   - background layers (kenBurns/breathe/twinkle), background video block
//   - BGM + sound rules, expression timeline, line images, seText

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parse as yamlParse, stringify as yamlStringify } from 'yaml';
import { expandHome, log } from './headless-common.mts';
import { synthesizeVoice } from './ttsSynth.mts';
import { getTtsSpokenText, getSubtitleDisplayText } from '../src/utils/pronunciation';
import type { Character, VoiceItem } from '../src/types';

type Dict = Record<string, any>;

function isDict(v: unknown): v is Dict {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function deepMerge<T extends Dict>(base: T, override: Dict): T {
  for (const [key, value] of Object.entries(override)) {
    if (isDict(value) && isDict((base as Dict)[key])) {
      deepMerge((base as Dict)[key] as Dict, value);
    } else {
      (base as Dict)[key] = value;
    }
  }
  return base;
}

/**
 * Python互換の round()。倍精度の「厳密な10進値」を round-half-even で丸める。
 * Math.round(v * f) / f は v*f の浮動小数誤差で 75.0345 → 75.035 のように
 * 1 目盛りズレる（Python は 75.034）。build_dialogue.py と完全一致させる。
 */
function round(v: number, digits = 3): number {
  if (!Number.isFinite(v) || v === 0) return v === 0 ? 0 : v;
  const neg = v < 0;
  const abs = Math.abs(v);
  // toFixed は 2 進値の正しく丸めた 10 進表現。tie 判定用に下位桁も出す。
  const s = abs.toFixed(Math.min(100, digits + 15));
  const dot = s.indexOf('.');
  const intPart = dot >= 0 ? s.slice(0, dot) : s;
  const frac = dot >= 0 ? s.slice(dot + 1) : '';
  const kept = frac.slice(0, digits);
  const rest = frac.slice(digits);
  let up = false;
  if (rest.length && /[1-9]/.test(rest)) {
    if (Number(rest[0]) > 5 || (Number(rest[0]) === 5 && /[1-9]/.test(rest.slice(1)))) up = true;
    else if (Number(rest[0]) === 5) {
      // half-even: 保持末尾桁（digits=0 なら整数部の末尾）が奇数のときだけ切り上げ
      const lastKept = kept.length > 0 ? kept[kept.length - 1] : (intPart || '0').slice(-1);
      up = Number(lastKept) % 2 === 1;
    }
  }
  let combined = BigInt((intPart || '0') + (kept || '0'.repeat(digits)));
  if (up) combined += 1n;
  const scale = 10n ** BigInt(digits);
  // 単一の除算で正しく丸められた double を得る（q + r/scale は 1 ulp ズレる）
  const out = Number(combined) / Number(scale);
  return neg ? -out : out;
}

/** Python の round()（整数・half-even）。Math.round は -189.5 → -189 とズレる。 */
function roundInt(v: number): number {
  return round(v, 0);
}

// ------------------------------------------------------------------ assets

function pngSize(p: string): [number, number] {
  try {
    const head = Buffer.alloc(24);
    const fd = fs.openSync(p, 'r');
    fs.readSync(fd, head, 0, 24, 0);
    fs.closeSync(fd);
    // NOTE: 'ascii' は上位ビットを落とす（0x89 → \t）ため latin1 で比較する
    if (head.toString('latin1', 0, 8) === '\u0089PNG\r\n\u001a\n') {
      return [head.readUInt32BE(16), head.readUInt32BE(20)];
    }
  } catch { /* fall through */ }
  return [600, 800];
}

// ------------------------------------------------------------------ styles

type Style = Dict;

function markerStyle(t: Dict, size: number, fill: string, lineHeight = 1.3, shadow = true): Style {
  const p = t.palette as Dict;
  const heading = (t.headings ?? {}) as Dict;
  const technical = heading.style === 'technical';
  const plain = heading.style === 'ink';
  return {
    fontSize: size,
    fontFamily: (t.fonts as Dict).heading,
    fontWeight: '900',
    textColor: fill,
    strokeColor: p.stroke ?? p.white,
    strokeWidth: technical || plain ? 0 : Math.max(3, roundInt(size * 0.12)),
    outerStrokeColor: technical ? (p.stroke ?? '#0b1017') : p.ink,
    outerStrokeWidth: plain ? 0 : technical ? Math.max(3, roundInt(size * 0.055)) : Math.max(5, roundInt(size * 0.19)),
    hasShadow: !(technical || plain) && shadow,
    shadowColor: 'rgba(36,64,107,0.22)',
    shadowBlur: 12,
    shadowOffsetY: 5,
    letterSpacing: 2,
    lineHeight,
    bgStyle: 'none',
    yOffsetPercent: 10,
    align: 'center',
    rubyDisplay: 'above',
  };
}

function bodyStyle(t: Dict, size: number, fill?: string, lineHeight = 1.35, weight = '900'): Style {
  const p = t.palette as Dict;
  return {
    fontSize: size,
    fontFamily: (t.fonts as Dict).body,
    fontWeight: weight,
    textColor: fill ?? p.ink,
    strokeColor: '#ffffff',
    strokeWidth: 0,
    outerStrokeColor: '#ffffff',
    outerStrokeWidth: 0,
    hasShadow: false,
    letterSpacing: 1,
    lineHeight,
    bgStyle: 'none',
    yOffsetPercent: 10,
    align: 'center',
    rubyDisplay: 'above',
  };
}

function telopTextStyle(t: Dict, size: number, fill: string): Style {
  const p = t.palette as Dict;
  return {
    fontSize: size,
    fontFamily: (t.fonts as Dict).heading,
    fontWeight: '900',
    textColor: fill,
    strokeColor: p.stroke ?? p.white,
    strokeWidth: Math.max(3, roundInt(size * 0.075)),
    outerStrokeColor: p.ink,
    outerStrokeWidth: Math.max(4, roundInt(size * 0.085)),
    hasShadow: true,
    shadowColor: 'rgba(22,49,78,0.28)',
    shadowBlur: 14,
    shadowOffsetY: 7,
    letterSpacing: 2,
    lineHeight: 1.16,
    bgStyle: 'none',
    yOffsetPercent: 10,
    align: 'center',
    rubyDisplay: 'above',
  };
}

/** Approximate the widest line in em (full-width kana/kanji = 1). */
// East Asian Width W/F/A ranges (Unicode 15, generated from Python unicodedata)
// so sizing matches build_dialogue.py exactly (e.g. "→" counts as wide).
const EAW_WIDE_RANGES: Array<[number, number]> = [[4352,4447],[8208,8208],[8211,8214],[8216,8217],[8220,8221],[8224,8226],[8228,8231],[8240,8240],[8242,8243],[8245,8245],[8251,8251],[8254,8254],[8308,8308],[8319,8319],[8321,8324],[8364,8364],[8451,8451],[8453,8453],[8457,8457],[8467,8467],[8470,8470],[8481,8482],[8486,8486],[8491,8491],[8531,8532],[8539,8542],[8544,8555],[8560,8569],[8585,8585],[8592,8601],[8632,8633],[8658,8658],[8660,8660],[8679,8679],[8704,8704],[8706,8707],[8711,8712],[8715,8715],[8719,8719],[8721,8721],[8725,8725],[8730,8730],[8733,8736],[8739,8739],[8741,8741],[8743,8748],[8750,8750],[8756,8759],[8764,8765],[8776,8776],[8780,8780],[8786,8786],[8800,8801],[8804,8807],[8810,8811],[8814,8815],[8834,8835],[8838,8839],[8853,8853],[8857,8857],[8869,8869],[8895,8895],[8978,8978],[8986,8987],[9001,9002],[9193,9196],[9200,9200],[9203,9203],[9312,9449],[9451,9547],[9552,9587],[9600,9615],[9618,9621],[9632,9633],[9635,9641],[9650,9651],[9654,9655],[9660,9661],[9664,9665],[9670,9672],[9675,9675],[9678,9681],[9698,9701],[9711,9711],[9725,9726],[9733,9734],[9737,9737],[9742,9743],[9748,9749],[9756,9756],[9758,9758],[9776,9783],[9792,9792],[9794,9794],[9800,9811],[9824,9825],[9827,9829],[9831,9834],[9836,9837],[9839,9839],[9855,9855],[9866,9871],[9875,9875],[9886,9887],[9889,9889],[9898,9899],[9917,9919],[9924,9953],[9955,9955],[9960,9983],[9989,9989],[9994,9995],[10024,10024],[10045,10045],[10060,10060],[10062,10062],[10067,10069],[10071,10071],[10102,10111],[10133,10135],[10160,10160],[10175,10175],[11035,11036],[11088,11088],[11093,11097],[11904,11929],[11931,12019],[12032,12245],[12272,12350],[12353,12438],[12441,12543],[12549,12591],[12593,12686],[12688,12773],[12783,12830],[12832,42124],[42128,42182],[43360,43388],[44032,55203],[57344,64255],[65024,65049],[65072,65106],[65108,65126],[65128,65131],[65281,65376],[65504,65510],[65533,65533],[94176,94180],[94192,94193],[94208,100343],[100352,101589],[101631,101640],[110576,110579],[110581,110587],[110589,110590],[110592,110882],[110898,110898],[110928,110930],[110933,110933],[110948,110951],[110960,111355],[119552,119638],[119648,119670],[126980,126980],[127183,127183],[127232,127242],[127248,127277],[127280,127337],[127344,127404],[127488,127490],[127504,127547],[127552,127560],[127568,127569],[127584,127589],[127744,127776],[127789,127797],[127799,127868],[127870,127891],[127904,127946],[127951,127955],[127968,127984],[127988,127988],[127992,128062],[128064,128064],[128066,128252],[128255,128317],[128331,128334],[128336,128359],[128378,128378],[128405,128406],[128420,128420],[128507,128591],[128640,128709],[128716,128716],[128720,128722],[128725,128727],[128732,128735],[128747,128748],[128756,128764],[128992,129003],[129008,129008],[129292,129338],[129340,129349],[129351,129535],[129648,129660],[129664,129673],[129679,129734],[129742,129756],[129759,129769],[129776,129784],[131072,196605]];

function isWideChar(code: number): boolean {
  let lo = 0;
  let hi = EAW_WIDE_RANGES.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const [s, e] = EAW_WIDE_RANGES[mid];
    if (code < s) hi = mid - 1;
    else if (code > e) lo = mid + 1;
    else return true;
  }
  return false;
}

function textEmWidth(text: string): number {
  let width = 0;
  let widest = 0;
  for (const ch of text) {
    if (ch === '\n') {
      widest = Math.max(widest, width);
      width = 0;
      continue;
    }
    width += isWideChar(ch.codePointAt(0) ?? 0) ? 1.0 : 0.58;
  }
  return Math.max(1.0, widest, width);
}

// ------------------------------------------------------- pronunciation/cues

/** `PID(ピーアイディー)` → 字幕は「PID」/ 音声は「ピーアイディー」。TS本体を再利用。 */

function phraseUnits(text: string): string[] {
  const parts = text.match(/[^。！？!?、，]+[。！？!?、，]?/g) ?? [];
  return parts.map((s) => s.trim()).filter(Boolean);
}

function subtitleCues(spoken: string, display: string, duration: number, maxChars = 32): Dict[] {
  const spokenUnits = phraseUnits(spoken);
  const displayUnits = phraseUnits(display);
  if (spokenUnits.length !== displayUnits.length || displayUnits.length === 0) return [];

  const groups: Array<[string, string]> = [];
  let spokenGroup: string[] = [];
  let displayGroup: string[] = [];
  displayUnits.forEach((displayUnit, index) => {
    spokenGroup.push(spokenUnits[index]);
    displayGroup.push(displayUnit);
    const current = displayGroup.join('');
    const nextLength = index + 1 < displayUnits.length ? displayUnits[index + 1].length : 0;
    const sentenceEnd = /[。！？!?]$/.test(displayUnit);
    const enoughText = current.length >= Math.min(14, maxChars);
    const wouldOverflow = nextLength > 0 && current.length + nextLength > maxChars;
    if (sentenceEnd || current.length >= maxChars || (enoughText && wouldOverflow)) {
      groups.push([spokenGroup.join(''), current]);
      spokenGroup = [];
      displayGroup = [];
    }
  });
  if (displayGroup.length) groups.push([spokenGroup.join(''), displayGroup.join('')]);
  if (groups.length < 2) return [];

  const weight = (s: string): number => {
    const body = s.replace(/[\s、，。！？!?]/g, '').length;
    const pause = /[。！？!?]$/.test(s) ? 2.4 : 0.8;
    return Math.max(1, body) + pause;
  };
  const weights = groups.map(([s]) => weight(s));
  const totalWeight = weights.reduce((a, b) => a + b, 0);
  const cues: Dict[] = [];
  let elapsed = 0;
  groups.forEach(([spokenText, displayText], i) => {
    cues.push({ start: round((duration * elapsed) / totalWeight), text: displayText.replace(/[、，]+$/, '') });
    elapsed += weights[i];
  });
  return cues;
}

function expressionTimeline(raw: unknown, duration: number): Dict[] {
  if (!Array.isArray(raw)) return [];
  const points: Dict[] = [];
  for (const entry of raw) {
    if (!isDict(entry)) continue;
    const expression = entry.expression ?? entry.expr;
    const at = Number(entry.time ?? entry.at);
    if (!expression || !Number.isFinite(at)) continue;
    points.push({ time: round(Math.max(0, Math.min(duration, at))), expression: String(expression) });
  }
  return points.sort((a, b) => (a.time as number) - (b.time as number));
}

// ------------------------------------------------------------- item builders

function textItem(
  itemId: string, start: number, duration: number, body: string,
  x: number, y: number, width: number, style: Style,
  opts: {
    animation?: string | null; amplitude?: number; speed?: number; delay?: number;
    layer?: number; fadeIn?: number; fadeOut?: number; animIn?: string;
    displayInterval?: number;
  } = {}
): Dict {
  const item: Dict = {
    id: itemId, type: 'text', layer: opts.layer ?? 4,
    startTime: round(start), duration: round(duration),
    name: body.split('\n')[0].slice(0, 30), text: body,
    xPercent: x, yPercent: y, widthPercent: width,
    align: 'center', style,
    fadeIn: opts.fadeIn ?? 0.35, fadeOut: opts.fadeOut ?? 0.25,
    animIn: opts.animIn ?? 'pop', animOut: 'fade',
  };
  if (opts.displayInterval && opts.displayInterval > 0) {
    item.displayInterval = round(opts.displayInterval);
    item.displayDirection = 'from-first';
  }
  if (opts.animation) {
    item.charAnimation = opts.animation;
    item.charAnimationAmplitude = opts.amplitude ?? 4;
    item.charAnimationSpeed = opts.speed ?? 0.8;
    item.charAnimationDelay = opts.delay ?? 0.045;
  }
  return item;
}

function imageItem(
  itemId: string, start: number, duration: number, src: string,
  x: number, y: number, width: number, height: number,
  layer = 3, fadeIn = 0.4, fadeOut = 0.25, animIn = 'pop', opacity = 1
): Dict {
  return {
    id: itemId, type: 'image', layer,
    startTime: round(start), duration: round(duration),
    name: itemId, src,
    x, y, width, height,
    opacity, fadeIn, fadeOut,
    animIn, animOut: 'fade',
  };
}

function shapeItem(
  itemId: string, start: number, duration: number, x: number, y: number,
  width: number, height: number, fill: string, stroke?: string | null,
  radius = 30, opts: {
    layer?: number; shape?: string; rotation?: number; opacity?: number;
    animIn?: string; fadeIn?: number; fadeOut?: number; strokeWidth?: number;
  } = {}
): Dict {
  return {
    id: itemId, type: 'shape', shape: opts.shape ?? 'rectangle', layer: opts.layer ?? 3,
    startTime: round(start), duration: round(duration), name: itemId,
    x, y, width, height,
    fillColor: fill, strokeColor: stroke ?? null,
    strokeWidth: stroke ? (opts.strokeWidth ?? 4) : 0,
    cornerRadius: radius, rotation: opts.rotation ?? 0, opacity: opts.opacity ?? 1,
    fadeIn: opts.fadeIn ?? 0.35, fadeOut: opts.fadeOut ?? 0.25,
    animIn: opts.animIn ?? 'pop', animOut: 'fade',
  };
}

function audioItem(
  itemId: string, start: number, duration: number, src: string,
  volume: number, bgm = false, fadeIn = 0, fadeOut = 0
): Dict {
  return {
    id: itemId, type: 'audio', layer: 1,
    startTime: round(start), duration: round(duration),
    name: itemId, src, volume,
    isBgm: bgm, loop: bgm, fadeIn, fadeOut,
  };
}

// ------------------------------------------------------------- x/y presets

const XY_PRESETS: Record<string, Record<string, number>> = {
  x: { left: 36, center: 50, right: 64 },
  y: { top: 30, center: 42, bottom: 56 },
};

function resolveXy(value: unknown, axis: 'x' | 'y', fallback: number): number {
  if (value === null || value === undefined) return fallback;
  if (typeof value === 'string') return XY_PRESETS[axis][value] ?? fallback;
  return Number(value);
}

// ------------------------------------------------------------- react/telop

const REACT_PRESETS: Record<string, Dict> = {
  shock: { anim: 'punch', burst: true, burstColor: '#ffd23f', flash: true, se: 'aurora/sfx/boing.wav', seVol: 0.25, seDur: 0.5, expr: 'shock' },
  tsukkomi: { anim: 'shake', burst: true, burstColor: '#ff5a5a', se: 'aurora/sfx/boing.wav', seVol: 0.25, seDur: 0.5, expr: 'angry' },
  cool: { anim: 'punch', burst: true, burstColor: '#3fd0c9', flash: true, se: 'aurora/sfx/whoosh.wav', seVol: 0.2, seDur: 0.6, expr: 'smile' },
  pop: { anim: 'pop', burst: false, se: 'aurora/sfx/pop.wav', seVol: 0.18, seDur: 0.3 },
  laugh: { anim: 'bounce', burst: false, expr: 'smile' },
  sweat: { anim: 'shake', burst: false, expr: 'trouble', se: 'aurora/sfx/whoosh.wav', seVol: 0.12, seDur: 0.4 },
  don: { anim: 'punch', burst: true, burstColor: '#ffd23f', flash: true, se: 'aurora/sfx/don.wav', seVol: 0.3, seDur: 0.7, expr: 'shock', seText: { text: 'ドン！', yPercent: 38, size: 120 } },
  pin: { anim: 'pop', burst: false, flash: true, se: 'aurora/sfx/picon.wav', seVol: 0.2, seDur: 0.4, expr: 'smile', seText: { text: 'ピン！', yPercent: 36, size: 92, color: '#7cc7ff', rotate: 3 } },
  muka: { anim: 'shake', burst: true, burstColor: '#ff5a5a', se: 'aurora/sfx/buzzer.wav', seVol: 0.16, seDur: 0.5, expr: 'angry' },
};

const SUBTITLE_PRESETS: Record<string, Dict> = {
  plate: {},
  crisp: {
    fontSize: 48, textColor: '#101418', letterSpacing: 0, lineHeight: 1.28,
    rubyDisplay: 'hidden',
    bubble: { borderColor: '#101418', borderWidth: 5, radius: 20, paddingX: 30, paddingY: 12, shadow: true },
  },
  plain: {
    fontSize: 48, textColor: '#101418', letterSpacing: 0, lineHeight: 1.28,
    bubble: { borderColor: '#101418', borderWidth: 5, radius: 20, paddingX: 30, paddingY: 12, shadow: false },
  },
  sick: {
    fontSize: 48, fontWeight: '900', textColor: '#ffffff',
    strokeColor: '#0b1017', strokeWidth: 0,
    outerStrokeColor: '#cfe3f0', outerStrokeWidth: 0,
    hasShadow: false, letterSpacing: 2, lineHeight: 1.35,
    rubyDisplay: 'hidden', bgStyle: 'pill', bgColor: 'rgba(13,20,28,0.88)',
    bubble: { enabled: false },
  },
  edgestroke: {
    fontSize: 50, textColor: '#ffffff', strokeColor: '#ffffff', strokeWidth: 0,
    outerStrokeColor: '#1e3a52', outerStrokeWidth: 9, hasShadow: true,
    shadowColor: 'rgba(20,40,70,0.35)', shadowBlur: 14, shadowOffsetY: 6,
    letterSpacing: 1, bubble: { enabled: false },
  },
  band: {
    fontSize: 56, textColor: '#ffffff', strokeColor: '#ffffff', strokeWidth: 0,
    outerStrokeColor: '#101418', outerStrokeWidth: 0, hasShadow: false,
    letterSpacing: 1, lineHeight: 1.5, bgStyle: 'pill',
    bgColor: 'rgba(16,20,24,0.82)', yOffsetPercent: 8.5,
    rubyDisplay: 'hidden', bubble: { enabled: false },
  },
  whisper: {
    fontSize: 34, fontWeight: '700', textColor: '#c5ccd3',
    strokeColor: '#0b1017', strokeWidth: 0,
    outerStrokeColor: '#64748b', outerStrokeWidth: 4, hasShadow: false,
    letterSpacing: 1, lineHeight: 1.35, bgStyle: 'none',
    yOffsetPercent: 25, maxWidthPercent: 58,
    rubyDisplay: 'hidden', bubble: { enabled: false },
  },
  tsukkomi: {
    fontSize: 56, textColor: '#fde047', strokeColor: '#0b1017', strokeWidth: 2,
    outerStrokeColor: '#df7b82', outerStrokeWidth: 8, hasShadow: false,
    letterSpacing: 1, lineHeight: 1.35, bgStyle: 'none',
    yOffsetPercent: 18, maxWidthPercent: 72,
    rubyDisplay: 'hidden', bubble: { enabled: false },
  },
};

// ------------------------------------------------------------- characters

function loadProfiles(p: string): Dict {
  const raw = yamlParse(fs.readFileSync(p, 'utf8'));
  return isDict(raw) && isDict(raw.characters) ? (raw.characters as Dict) : {};
}

function scriptArtDir(c: Dict): string {
  return String(c.artDir ?? 'assets/aurora/characters');
}

function charImageMetrics(template: Dict, c: Dict, root: string): [number, number, number] {
  const sprite = String(c.spritePrefix ?? String(c.id).replace(/^sd-/, ''));
  const [w, h] = pngSize(path.join(root, scriptArtDir(c), `${sprite}_idle.png`));
  const ratio = h ? w / h : 0.75;
  const targetH = ratio <= 0.65 ? 0.72 : Math.max(0.54, 0.72 - (ratio - 0.65) * 0.35);
  const canvasH = (template.canvas as Dict).height as number;
  const scale = ((template.characters as Dict).scale as number) ?? 1.0;
  const imageH = canvasH * targetH * scale;
  const imageW = ratio * imageH;
  const bottomMargin = ((template.characters as Dict).bottomMargin as number) ?? 0;
  return [roundInt(imageW), roundInt(imageH), roundInt(canvasH - imageH - bottomMargin)];
}

function charBaseX(template: Dict, c: Dict, imageW: number): number {
  const cfg = template.characters as Dict;
  const side = String(c.side ?? 'left');
  if (side === 'left') return (cfg.leftX as number) ?? 60;
  if ('rightX' in cfg) return cfg.rightX as number;
  const canvasW = (template.canvas as Dict).width as number;
  return canvasW - ((cfg.leftX as number) ?? 60) - imageW;
}

function charScreenCenter(template: Dict, c: Dict, root: string): [number, number] {
  const [imgW, imgH, top] = charImageMetrics(template, c, root);
  const x = charBaseX(template, c, imgW);
  return [x + imgW / 2, top + imgH * 0.36];
}

function subtitlePreset(template: Dict, name: string): Dict {
  const preset = structuredClone(SUBTITLE_PRESETS[name] ?? {});
  const custom = (template.subtitlePresets as Dict | undefined)?.[name];
  if (isDict(custom)) deepMerge(preset, custom);
  return preset;
}

function subtitleStyle(template: Dict, c: Dict, extra?: Dict): Style {
  const pal = template.palette as Dict;
  const charsCfg = template.characters as Dict;
  const bubbleCfg = charsCfg.bubble as Dict;
  const bubbleTail = bubbleCfg.tail as Dict | undefined;
  const subCfg = (template.subtitle ?? {}) as Dict;
  let base: Dict = {
    fontSize: 44,
    fontFamily: (template.fonts as Dict).body,
    fontWeight: '900',
    textColor: pal.ink,
    strokeColor: '#ffffff', strokeWidth: 0,
    outerStrokeColor: '#ffffff', outerStrokeWidth: 0,
    hasShadow: false, letterSpacing: 1, lineHeight: 1.18,
    bgStyle: 'none', yOffsetPercent: 10.5,
    xOffsetPercent: 50,
    maxWidthPercent: bubbleCfg.maxWidthPercent,
    align: 'center',
    rubyDisplay: 'hidden',
    bubble: {
      enabled: bubbleCfg.enabled,
      fillColor: bubbleCfg.fill ?? pal.white,
      borderColor: c.border ?? pal.pink,
      borderWidth: bubbleCfg.borderWidth ?? 5,
      radius: bubbleCfg.radius ?? 32,
      paddingX: bubbleCfg.paddingX ?? 34,
      paddingY: bubbleCfg.paddingY ?? 14,
      shadow: bubbleCfg.shadow ?? true,
      tail: bubbleTail && (bubbleTail.enabled ?? true)
        ? {
            side: String(c.side ?? 'left') === 'left' ? 'left' : 'right',
            yPercent: bubbleTail.yPercent ?? 0.8,
            size: bubbleTail.size ?? 26,
            offsetX: 0,
          }
        : { side: 'none' },
    },
  };
  const layers: Dict[] = [subCfg, (c.subtitle as Dict) ?? {}, extra ?? {}];
  for (const layer of layers.slice(0, 2)) {
    const preset = subtitlePreset(template, String(layer.preset ?? ''));
    if (preset) base = deepMerge(base, structuredClone(preset));
  }
  for (const layer of layers.slice(0, 2)) {
    const { preset: _p, ...rest } = layer;
    if (Object.keys(rest).length) base = deepMerge(base, rest);
  }
  if ((subCfg.speakerAccent ?? true) && c.border) {
    (base.bubble as Dict).borderColor = c.border;
    if (base.textColor !== '#ffffff') base.textColor = c.ink ?? base.textColor;
  }
  if ((subCfg.speakerAccent ?? true) && c.border && base.textColor === '#ffffff' && !(base.bubble as Dict).enabled) {
    base.outerStrokeColor = c.border;
    if (!(base.outerStrokeWidth > 0)) base.outerStrokeWidth = 4;
    base.strokeColor = '#0b1017';
    base.strokeWidth = 0;
  }
  const extraLayer = layers[2];
  if (Object.keys(extraLayer).length) {
    const preset = subtitlePreset(template, String(extraLayer.preset ?? ''));
    if (preset) base = deepMerge(base, structuredClone(preset));
    const { preset: _p, ...rest } = extraLayer;
    if (Object.keys(rest).length) base = deepMerge(base, rest);
  }
  return base;
}

function buildCharacter(template: Dict, c: Dict, root: string): Character {
  const artDir = scriptArtDir(c);
  const charId = String(c.id);
  const side = String(c.side ?? 'left');
  const charsCfg = template.characters as Dict;
  const [imageW, , imageTop] = charImageMetrics(template, c, root);
  const x = charBaseX(template, c, imageW);

  const sprite = String(c.spritePrefix ?? charId.replace(/^sd-/, ''));
  const asset = (rel: string): string => {
    const p = path.resolve(root, rel);
    return fs.existsSync(p) ? p : path.resolve(root, artDir, rel.replace(/^assets\//, ''));
  };
  const avatar: Dict = {
    idle: asset(`${artDir}/${sprite}_idle.png`),
    blinking: asset(`${artDir}/${sprite}_blink.png`),
    lipFlap: false,
    mouths: Object.fromEntries(['a', 'i', 'u', 'e', 'o'].map((k) => [k, asset(`${artDir}/${sprite}_mouth_${k}.png`)])),
    expressions: Object.fromEntries(['smile', 'shock', 'trouble', 'angry'].map((k) => [k, asset(`${artDir}/${sprite}_${k}.png`)])),
  };
  const avatarOverrides = (c.avatar ?? {}) as Dict;
  for (const [k, v] of Object.entries(avatarOverrides)) {
    if (isDict(v) && isDict(avatar[k])) Object.assign(avatar[k], v);
    else avatar[k] = v;
  }
  const character: Dict = {
    id: charId, name: c.name ?? charId,
    ttsProviderId: (template.voice as Dict).provider,
    speakerId: c.speakerId ?? 1,
    ttsVoice: c.voice ?? 'f1',
    position: side, scale: charsCfg.scale,
    customX: x, customY: imageTop,
    flipH: (charsCfg.flipInner ?? true) && side === 'left',
    voiceVolume: 1, speedScale: c.speed ?? 1.0,
    speechStyle: c.speech,
    expressionNotes: c.exprs,
    idleMotion: charsCfg.idleMotion ?? 'bob',
    idleMotionAmount: charsCfg.idleMotionAmount ?? 1.2,
    idleMotionSpeed: charsCfg.idleMotionSpeed ?? 0.38,
    edgeColor: charsCfg.edgeColor ?? '#ffffff',
    edgeWidth: charsCfg.edgeWidth ?? 0,
    mouthStyle: charsCfg.mouthStyle ?? 'still',
    mouthFlapHz: charsCfg.mouthFlapHz ?? 1.6,
    mouthOpenSprite: charsCfg.mouthOpenSprite ?? 'a',
    avatar,
    subtitleStyle: subtitleStyle(template, c),
  };
  return character as unknown as Character;
}

// ------------------------------------------------------------ section types

interface Section {
  key: string;
  kind: string;
  title?: string;
  lines?: Dict[];
  start?: number;
  end?: number;
  duration?: number;
  lineTimes?: Array<[number, number]>;
  [k: string]: unknown;
}

interface CompileCtx {
  script: Dict;
  template: Dict;
  profiles: Dict;
  root: string;
  items: Dict[];
  markers: Dict[];
  voiceIndex: number;
  totalLines: number;
}

// ------------------------------------------------------------------ telop

function buildTelop(
  items: Dict[], itemId: string, start: number, lineDuration: number,
  text: string, spec: Dict, template: Dict, artDir: string, root: string
): void {
  const cfg = (template.telop ?? {}) as Dict;
  const pal = template.palette as Dict;
  const canvasW = (template.canvas as Dict).width as number;
  const canvasH = (template.canvas as Dict).height as number;
  const styleName = String(spec.style ?? cfg.defaultStyle ?? 'impact');
  const accent = String(spec.color ?? cfg.color ?? pal.accent);
  const yPercent = Number(spec.yPercent ?? cfg.yPercent ?? 30);
  const requestedSize = Number(spec.size ?? cfg.fontSize ?? 104);
  const duration = Math.min(Number(spec.duration ?? cfg.duration ?? 1.55), Math.max(0.8, lineDuration));
  const centerX = (canvasW * Number(spec.xPercent ?? 50)) / 100;
  const centerY = (canvasH * yPercent) / 100;

  const widthPercent = ['plate', 'technical', 'comic'].includes(styleName)
    ? Number(cfg.plateMaxWidthPercent ?? 40)
    : Number(cfg.maxWidthPercent ?? 72);
  const maxCardW = (canvasW * widthPercent) / 100;
  const em = textEmWidth(text);
  const size = Math.max(54, Math.min(requestedSize, Math.floor((maxCardW - 190) / em)));
  const textW = em * size;
  const cardW = Math.max(Math.min(600, maxCardW), Math.min(maxCardW, textW + 190));
  const lines = text.split('\n').length;
  const cardH = Math.max(178, size * (1.16 * lines) + 78);
  const cardX = centerX - cardW / 2;
  const cardY = centerY - cardH / 2;
  const layer = 4;
  let badge = spec.badge !== undefined ? spec.badge : (['impact', 'comic'].includes(styleName) ? cfg.badge : null);

  let textStyle: Style;
  if (styleName === 'technical') {
    items.push(shapeItem(`${itemId}_shadow`, start, duration, cardX + 8, cardY + 10, cardW, cardH,
      'rgba(0,0,0,0.42)', undefined, 3, { layer, animIn: 'none', fadeIn: 0.12, fadeOut: 0.2 }));
    items.push(shapeItem(`${itemId}_plate`, start, duration, cardX, cardY, cardW, cardH,
      pal.panel ?? '#121a24', accent, 3, { layer: layer + 0.1, animIn: 'none', fadeIn: 0.12, fadeOut: 0.2, strokeWidth: 3 }));
    items.push(shapeItem(`${itemId}_bar`, start + 0.03, duration - 0.03, cardX + 20, cardY + 24, 6, cardH - 48,
      accent, undefined, 1, { layer: layer + 0.2, animIn: 'none', fadeIn: 0.12, fadeOut: 0.2 }));
    textStyle = telopTextStyle(template, size, pal.ink ?? '#d8e6ef');
    textStyle.strokeColor = pal.stroke ?? '#0b1017';
    textStyle.outerStrokeColor = accent;
    textStyle.outerStrokeWidth = 3;
    textStyle.letterSpacing = 3;
  } else if (styleName === 'comic') {
    items.push(shapeItem(`${itemId}_shadow`, start, duration, cardX + 13, cardY + 15, cardW, cardH,
      'rgba(0,0,0,0.48)', undefined, 8, { layer, rotation: 1.0, animIn: 'zoom', fadeIn: 0.12, fadeOut: 0.2 }));
    items.push(shapeItem(`${itemId}_back`, start, duration, cardX + 9, cardY + 10, cardW, cardH,
      pal.orange, undefined, 8, { layer: layer + 0.05, rotation: -1.5, animIn: 'zoom', fadeIn: 0.12, fadeOut: 0.2 }));
    items.push(shapeItem(`${itemId}_plate`, start, duration, cardX, cardY, cardW, cardH,
      pal.panel ?? '#080a0c', accent, 8, { layer: layer + 0.1, rotation: -0.6, animIn: 'zoom', fadeIn: 0.12, fadeOut: 0.2, strokeWidth: 4 }));
    textStyle = telopTextStyle(template, size, pal.white);
    textStyle.strokeColor = pal.stroke ?? '#0b1017';
    textStyle.strokeWidth = 3;
    textStyle.outerStrokeColor = accent;
    textStyle.outerStrokeWidth = 5;
    textStyle.hasShadow = false;
  } else if (styleName === 'impact') {
    items.push(shapeItem(`${itemId}_shadow`, start, duration, cardX + 15, cardY + 19, cardW, cardH,
      'rgba(15,139,141,0.16)', undefined, 34, { layer, rotation: -1.8, animIn: 'zoom', fadeIn: 0.16, fadeOut: 0.24 }));
    items.push(shapeItem(`${itemId}_back`, start, duration, cardX + 11, cardY + 12, cardW, cardH,
      pal.orange, undefined, 34, { layer, rotation: 1.1, animIn: 'zoom', fadeIn: 0.14, fadeOut: 0.24 }));
    items.push(shapeItem(`${itemId}_band`, start, duration, cardX, cardY, cardW, cardH,
      accent, undefined, 34, { layer: layer + 0.1, rotation: -1.2, animIn: 'zoom', fadeIn: 0.14, fadeOut: 0.24 }));
    items.push(shapeItem(`${itemId}_spark_a`, start + 0.08, duration - 0.08, cardX - 18, cardY - 22, 54, 54,
      pal.orange, undefined, 0, { layer: layer + 0.2, shape: 'star', rotation: 12, animIn: 'pop', fadeIn: 0.12, fadeOut: 0.2 }));
    items.push(shapeItem(`${itemId}_spark_b`, start + 0.16, duration - 0.16, cardX + cardW - 30, cardY + cardH - 18, 38, 38,
      pal.white, undefined, 0, { layer: layer + 0.2, shape: 'star', rotation: -18, animIn: 'pop', fadeIn: 0.12, fadeOut: 0.2 }));
    textStyle = telopTextStyle(template, size, pal.white);
    textStyle.strokeColor = pal.stroke ?? pal.white;
    textStyle.outerStrokeColor = pal.ink;
  } else if (styleName === 'plate') {
    items.push(shapeItem(`${itemId}_shadow`, start, duration, cardX + 13, cardY + 17, cardW, cardH,
      'rgba(30,58,82,0.13)', undefined, 36, { layer, rotation: -0.6, animIn: 'zoom', fadeIn: 0.16, fadeOut: 0.24 }));
    items.push(shapeItem(`${itemId}_plate`, start, duration, cardX, cardY, cardW, cardH,
      '#fffefb', accent, 34, { layer: layer + 0.1, rotation: -0.6, animIn: 'zoom', fadeIn: 0.14, fadeOut: 0.24, strokeWidth: 6 }));
    items.push(shapeItem(`${itemId}_bar`, start + 0.06, duration - 0.06, cardX + 25, cardY + 43, 13, cardH - 86,
      pal.orange, undefined, 7, { layer: layer + 0.2, rotation: -0.6, animIn: 'slide-left', fadeIn: 0.18, fadeOut: 0.2 }));
    textStyle = telopTextStyle(template, size, accent);
  } else {
    textStyle = telopTextStyle(template, size, accent);
    textStyle.outerStrokeWidth = Math.max(6, roundInt(size * 0.12));
  }

  if (badge) {
    badge = String(badge);
    const badgeW = Math.max(116, [...badge].length * 17 + 42);
    const badgeH = 42;
    const badgeX = cardX + 34;
    const badgeY = cardY - badgeH / 2;
    items.push(shapeItem(`${itemId}_badge`, start + 0.04, duration - 0.04, badgeX, badgeY, badgeW, badgeH,
      styleName === 'technical' ? pal.panel ?? '#121a24' : pal.white,
      accent, styleName === 'technical' ? 2 : badgeH / 2,
      {
        layer: layer + 0.3, rotation: styleName === 'technical' ? 0 : -1.2,
        animIn: styleName === 'technical' ? 'none' : 'pop', fadeIn: 0.12, fadeOut: 0.2,
        strokeWidth: styleName === 'technical' ? 2 : 4,
      }));
    const badgeStyle = bodyStyle(template, 24, accent, 1.0);
    badgeStyle.fontWeight = '900';
    badgeStyle.letterSpacing = 2;
    items.push(textItem(`${itemId}_badge_text`, start + 0.05, duration - 0.05, badge,
      ((badgeX + badgeW / 2) / canvasW) * 100, ((badgeY + badgeH / 2) / canvasH) * 100,
      (badgeW / canvasW) * 100, badgeStyle, { animIn: 'pop', fadeIn: 0.1, fadeOut: 0.18, layer: 6 }));
  }

  const revealInterval = Number(spec.displayInterval ?? cfg.displayInterval ?? 0.032);
  // Python .get(k, default) semantics: an explicit null in a preset disables the fallback.
  const se = spec.se !== undefined ? spec.se : cfg.se;
  items.push(textItem(`${itemId}_text`, start + 0.08, duration - 0.08, text,
    (centerX / canvasW) * 100, yPercent, (cardW / canvasW) * 100 + 6, textStyle,
    {
      animation: styleName === 'technical' ? null : 'bounce',
      amplitude: 4, speed: 1.15, delay: 0.035,
      fadeIn: 0.14, fadeOut: 0.2,
      animIn: styleName === 'technical' ? 'none' : 'pop', layer: 5,
      displayInterval: revealInterval,
    }));

  if (se) {
    items.push(audioItem(`${itemId}_se`, start + 0.04, Number(spec.seDuration ?? 0.35),
      path.resolve(root, artDir, String(se)), Number(spec.seVolume ?? cfg.seVolume ?? 0.14)));
  }
}

// ------------------------------------------------------- line-level helpers

function buildLineImage(
  items: Dict[], itemId: string, start: number, lineDuration: number,
  spec: Dict, template: Dict, root: string, artDir: string
): void {
  placeImage(items, itemId, start + 0.05, Math.max(0.8, lineDuration + Number(spec.extend ?? 0.15)),
    String(spec.src), spec, template, artDir, root);
}

function buildSeText(
  items: Dict[], itemId: string, start: number, lineDuration: number,
  rawSpec: unknown, template: Dict, root: string, artDir: string
): void {
  const cfg = (template.seText ?? {}) as Dict;
  let spec = isDict(rawSpec) ? rawSpec : { text: String(rawSpec) };
  const canvasW = (template.canvas as Dict).width as number;
  const text = String(spec.text);
  const maxWidthPercent = Number(spec.maxWidthPercent ?? cfg.maxWidthPercent ?? 58);
  const maxW = (canvasW * maxWidthPercent) / 100;
  let size = Number(spec.size ?? cfg.size ?? 96);
  const em = textEmWidth(text);
  size = Math.max(40, Math.min(size, Math.floor(maxW / em)));
  const xp = resolveXy(spec.xPercent, 'x', Number(cfg.xPercent ?? 50));
  const yp = resolveXy(spec.yPercent, 'y', Number(cfg.yPercent ?? 36));
  const duration = Math.min(Number(spec.duration ?? cfg.duration ?? 1.1), Math.max(0.6, lineDuration));
  const style = telopTextStyle(template, size, String(spec.color ?? cfg.color ?? '#ffd23f'));
  style.strokeColor = (template.palette as Dict).stroke ?? '#ffffff';
  style.outerStrokeColor = (template.palette as Dict).ink;
  style.outerStrokeWidth = Math.max(7, roundInt(size * 0.15));
  style.letterSpacing = 4;
  const item = textItem(itemId, start + 0.03, duration, text, xp, yp, maxWidthPercent + 8, style,
    { animation: 'bounce', amplitude: 6, speed: 1.5, delay: 0.03, fadeIn: 0.1, fadeOut: 0.22, animIn: 'zoom', layer: 5 });
  const rotation = Number(spec.rotate ?? cfg.rotate ?? -5);
  if (rotation) item.rotation = rotation;
  items.push(item);
  const se = spec.se !== undefined ? spec.se : cfg.se;
  if (se) {
    items.push(audioItem(`${itemId}_se`, start + 0.05, Number(spec.seDur ?? cfg.seDur ?? 0.5),
      path.resolve(root, artDir, String(se)), Number(spec.seVol ?? cfg.seVol ?? 0.24)));
  }
}

// --------------------------------------------------------------- placeImage

function placeImage(
  items: Dict[], itemId: string, start: number, duration: number, src: string,
  spec: Dict, template: Dict, artDir: string, root: string
): void {
  const canvasW = (template.canvas as Dict).width as number;
  const canvasH = (template.canvas as Dict).height as number;
  let p = path.resolve(root, src);
  if (!fs.existsSync(p)) p = path.resolve(root, artDir, src);
  const [imgW, imgH] = pngSize(p);
  const width = Number(spec.w ?? 420);
  const height = Number(spec.h ?? width * (imgH / imgW));
  let x: number;
  let y: number;
  if (spec.x !== undefined && typeof spec.x === 'number' && spec.coords !== 'percent') {
    x = Number(spec.x);
    y = Number(spec.y ?? 0);
  } else if (spec.coords === 'pixel') {
    x = Number(spec.x ?? 0);
    y = Number(spec.y ?? 0);
  } else {
    const xp = resolveXy(spec.x, 'x', 50);
    const yp = resolveXy(spec.y, 'y', 42);
    x = (canvasW * xp) / 100 - width / 2;
    y = (canvasH * yp) / 100 - height / 2;
  }
  const rotation = Number(spec.rotate ?? 0);
  const blur = Number(spec.blur ?? 0);
  const blurIn = Number(spec.blurIn ?? 0);
  const layer = Number(spec.layer ?? 3.4);
  const opacity = Number(spec.opacity ?? 1);
  const animIn = String(spec.animIn ?? 'pop');
  const fadeIn = Number(spec.fadeIn ?? 0.4);
  const fadeOut = Number(spec.fadeOut ?? 0.25);

  const decorate = (item: Dict): Dict => {
    const camera = spec.camera;
    if (isDict(camera) && !spec.frame) {
      const endScale = Number(camera.scale ?? 1.02);
      const endX = x + Number(camera.x ?? 0);
      const endY = y + Number(camera.y ?? 0);
      item.keyframes = [
        { id: `${item.id}_camera_a`, time: 0, x, y, scale: 1, easing: 'linear' },
        { id: `${item.id}_camera_b`, time: round(duration), x: round(endX, 2), y: round(endY, 2), scale: endScale },
      ];
    }
    return item;
  };

  if (spec.frame) {
    const pad = Math.max(10, width * 0.045);
    items.push(shapeItem(`${itemId}_shadow`, start, duration, x - pad + 10, y - pad + 16, width + pad * 2, height + pad * 2,
      'rgba(30,58,82,0.18)', undefined, 12, { layer: layer - 0.06, rotation, animIn, fadeIn: 0.24, fadeOut: 0.22 }));
    items.push(shapeItem(`${itemId}_frame`, start, duration, x - pad, y - pad, width + pad * 2, height + pad * 2,
      '#ffffff', undefined, 12, { layer: layer - 0.02, rotation, animIn, fadeIn: 0.2, fadeOut: 0.2 }));
  }

  if (blurIn > 0) {
    const sharp = decorate(imageItem(itemId, start, duration, p, x, y, width, height, layer, blurIn, fadeOut, animIn, opacity));
    const blurred = decorate(imageItem(`${itemId}_blur`, start, duration, p, x, y, width, height, layer - 0.01, 0.12, blurIn, animIn, opacity));
    blurred.effects = { blur: blur || 10 };
    if (rotation) { sharp.rotation = rotation; blurred.rotation = rotation; }
    items.push(blurred, sharp);
    return;
  }

  const item = decorate(imageItem(itemId, start, duration, p, x, y, width, height, layer, fadeIn, fadeOut, animIn, opacity));
  if (blur) item.effects = { blur };
  if (rotation) item.rotation = rotation;
  items.push(item);
}

function placeVideo(
  items: Dict[], itemId: string, start: number, duration: number,
  art: Dict, root: string
): void {
  const src = String(art.src);
  let p = path.resolve(root, src);
  if (!fs.existsSync(p)) p = path.resolve(root, String(art.artDirFallback ?? 'assets'), src);
  if (!fs.existsSync(p)) throw new Error(`video art not found: ${p}`);
  items.push({
    id: itemId, type: 'video', layer: Number(art.layer ?? 3.1),
    startTime: round(start), duration: round(duration),
    name: itemId, src: p,
    x: Number(art.x ?? 360), y: Number(art.y ?? 250),
    width: Number(art.w ?? 1200), height: Number(art.h ?? 675),
    volume: Number(art.volume ?? 0),
    offsetTime: Number(art.offset ?? 0),
    speed: Number(art.speed ?? 1),
    fit: String(art.fit ?? 'cover'),
    opacity: Number(art.opacity ?? 1),
    fadeIn: Number(art.fadeIn ?? 0.4),
    fadeOut: Number(art.fadeOut ?? 0.25),
    animIn: String(art.animIn ?? 'fade'), animOut: 'fade',
  });
}

// ------------------------------------------- section components (card etc.)

function panelPalette(template: Dict): [string, string, string] {
  const pal = template.palette as Dict;
  const panel = pal.panel ?? pal.white ?? '#ffffff';
  const accent = pal.accent ?? '#0f8b8d';
  const ink = pal.ink ?? pal.text ?? '#1a2430';
  return [panel, accent, ink];
}

function renderFactCard(items: Dict[], section: Section, template: Dict): void {
  let spec = section.card as Dict;
  if (!spec) return;
  if (typeof spec === 'string') spec = { text: spec };
  const start = section.start!;
  const end = section.end!;
  const key = section.key;
  const lineTimes = section.lineTimes ?? [];
  const [panel, accent, ink] = panelPalette(template);
  const w = Number(spec.w ?? 640);
  const h = Number(spec.h ?? 340);
  const side = String(spec.side ?? 'right');
  const defaultX = { left: 140, right: 1140, center: (1920 - w) / 2 }[side] ?? 1140;
  const x = Number(spec.x ?? defaultX);
  const y = Number(spec.y ?? 220);

  const cardStart = start + Number(spec.at ?? 0.35);
  let cardEnd = end - 0.3;
  if (spec.untilLine !== undefined && lineTimes.length) {
    const u = Number(spec.untilLine);
    if (u <= lineTimes.length) cardEnd = Math.min(cardEnd, lineTimes[u - 1][0] - 0.25);
  }
  const dur = cardEnd - cardStart;
  if (dur <= 0.5) return;

  items.push(shapeItem(`card_${key}`, cardStart, dur, x, y, w, h, panel, accent, 28,
    { layer: 3.15, animIn: 'pop', fadeIn: 0.35, fadeOut: 0.25, strokeWidth: 4 }));
  let ty = y;
  if (spec.title) {
    const tstyle = markerStyle(template, 36, accent, 1.1);
    tstyle.align = 'left';
    const titem = textItem(`card_title_${key}`, cardStart + 0.15, dur - 0.3, String(spec.title),
      0, 0, 0, tstyle, { layer: 4.2, animIn: 'fade', fadeIn: 0.3, fadeOut: 0.2 });
    // xPercent is the CENTER of the text box in the renderer: point it at the
    // middle of the card so the (w - 68) wide box starts at x + 34.
    titem.xPercent = round((x + w / 2) / 19.2, 2);
    titem.yPercent = round((y + 52) / 10.8, 2);
    titem.widthPercent = round((w - 68) / 19.2, 2);
    items.push(titem);
    ty = y + 104;
  }
  const bstyle = bodyStyle(template, 30, ink, 1.55);
  bstyle.align = 'left';
  const bitem = textItem(`card_body_${key}`, cardStart + 0.25, dur - 0.4, String(spec.text ?? ''),
    0, 0, 0, bstyle, { layer: 4.2, animIn: 'fade', fadeIn: 0.3, fadeOut: 0.2 });
  bitem.xPercent = round((x + w / 2) / 19.2, 2);
  bitem.yPercent = round((ty + (h - (ty - y)) / 2) / 10.8, 2);
  bitem.widthPercent = round((w - 68) / 19.2, 2);
  items.push(bitem);
}

function renderSteps(items: Dict[], section: Section, template: Dict): void {
  const raw = section.steps;
  if (!raw || !Array.isArray(raw)) return;
  const steps: Dict[] = raw.map((s: unknown) => (isDict(s) ? s : { label: String(s) }));
  const start = section.start!;
  const end = section.end!;
  const key = section.key;
  const [panel, accent, ink] = panelPalette(template);
  const pal = template.palette as Dict;
  const n = steps.length;
  const cardW = Number(section.stepCardW ?? Math.min(300, Math.floor(1560 / Math.max(1, n))));
  const cardH = Number(section.stepCardH ?? 190);
  const arrowW = 56;
  const rowW = n * cardW + (n - 1) * arrowW;
  const x0 = (1920 - rowW) / 2;
  const y = Number(section.stepY ?? 470);
  const interval = Number(section.stepInterval ?? 0.9);

  if (section.stepTitle) {
    items.push(textItem(`steps_title_${key}`, start + 0.2, end - start - 0.3, String(section.stepTitle),
      50, round((y - 110) / 10.8, 2), 70, markerStyle(template, 34, accent, 1.1),
      { animIn: 'fade', layer: 4.2 }));
  }

  steps.forEach((step, i) => {
    const t = start + 0.3 + i * interval;
    const cx = x0 + i * (cardW + arrowW);
    items.push(shapeItem(`step_${key}_${i}`, t, end - 0.3 - t, cx, y, cardW, cardH, panel, accent, 20,
      { layer: 3.2, animIn: 'pop', fadeIn: 0.3, fadeOut: 0.2, strokeWidth: 4 }));
    items.push(shapeItem(`step_num_${key}_${i}`, t, end - 0.3 - t, cx + 16, y + 14, 52, 52, accent, undefined, 26,
      { layer: 3.25, animIn: 'pop', fadeIn: 0.25, fadeOut: 0.2 }));
    const nstyle = bodyStyle(template, 26, '#ffffff', 1.0);
    items.push(textItem(`step_num_t_${key}_${i}`, t + 0.05, end - 0.35 - t, String(i + 1),
      0, 0, 0, nstyle, { layer: 4.3, animIn: 'fade', fadeIn: 0.2, fadeOut: 0.2 }));
    items[items.length - 1].xPercent = round((cx + 42) / 19.2, 2);
    items[items.length - 1].yPercent = round((y + 40) / 10.8, 2);
    items[items.length - 1].widthPercent = 10;
    const lstyle = bodyStyle(template, 30, ink, 1.3);
    items.push(textItem(`step_label_${key}_${i}`, t + 0.1, end - 0.4 - t, String(step.label ?? ''),
      0, 0, 0, lstyle, { layer: 4.3, animIn: 'fade', fadeIn: 0.25, fadeOut: 0.2 }));
    items[items.length - 1].xPercent = round((cx + cardW / 2) / 19.2, 2);
    items[items.length - 1].yPercent = round((y + (step.note ? 78 : cardH / 2)) / 10.8, 2);
    items[items.length - 1].widthPercent = round((cardW - 24) / 19.2, 2);
    if (step.note) {
      const nostyle = bodyStyle(template, 22, pal.caption ?? ink, 1.35);
      items.push(textItem(`step_note_${key}_${i}`, t + 0.15, end - 0.45 - t, String(step.note),
        0, 0, 0, nostyle, { layer: 4.3, animIn: 'fade', fadeIn: 0.25, fadeOut: 0.2 }));
      items[items.length - 1].xPercent = round((cx + cardW / 2) / 19.2, 2);
      items[items.length - 1].yPercent = round((y + cardH - 44) / 10.8, 2);
      items[items.length - 1].widthPercent = round((cardW - 20) / 19.2, 2);
    }
    if (i < n - 1) {
      const astyle = bodyStyle(template, 44, accent, 1.0);
      items.push(textItem(`step_arrow_${key}_${i}`, t + interval * 0.7, end - 0.35 - t - interval * 0.7, '→',
        0, 0, 0, astyle, { layer: 4.2, animIn: 'fade', fadeIn: 0.2, fadeOut: 0.2 }));
      items[items.length - 1].xPercent = round((cx + cardW + arrowW / 2) / 19.2, 2);
      items[items.length - 1].yPercent = round((y + cardH / 2) / 10.8, 2);
      items[items.length - 1].widthPercent = 6;
    }
  });
}

function renderQuiz(items: Dict[], section: Section, template: Dict): void {
  const spec = section.quiz as Dict | undefined;
  if (!spec) return;
  const start = section.start!;
  const end = section.end!;
  const key = section.key;
  const [panel, accent, ink] = panelPalette(template);
  const pal = template.palette as Dict;
  const pink = pal.pink ?? '#e56b8a';
  const q = String(spec.question ?? '');
  const options = ((spec.options ?? []) as unknown[]).map(String);
  if (!options.length) return;
  let answer = spec.answer !== undefined ? spec.answer : 0;
  if (typeof answer === 'string' && options.includes(answer)) answer = options.indexOf(answer);
  const answerIdx = Number(answer ?? -1);
  const mark = String(spec.mark ?? '⭕');

  const qy = Number(spec.qy ?? 250);
  items.push(shapeItem(`quiz_q_${key}`, start + 0.2, end - start - 0.5, 410, qy - 74, 1100, 148,
    panel, accent, 30, { layer: 3.2, animIn: 'pop', fadeIn: 0.3, fadeOut: 0.25, strokeWidth: 4 }));
  items.push(textItem(`quiz_q_t_${key}`, start + 0.35, end - start - 0.6, q, 50, round(qy / 10.8, 2), 62,
    markerStyle(template, 42, ink, 1.2), { layer: 4.3, animIn: 'fade', fadeIn: 0.25, fadeOut: 0.2 }));

  const n = options.length;
  const optW = Number(spec.optW ?? Math.min(400, Math.floor(1640 / n)));
  const optH = Number(spec.optH ?? 150);
  const gap = 44;
  const rowW = n * optW + (n - 1) * gap;
  const x0 = (1920 - rowW) / 2;
  const oy = Number(spec.oy ?? 500);
  const firstOpt = start + 0.7;
  const optGap = Number(spec.optInterval ?? 0.5);
  const lastOpt = firstOpt + (n - 1) * optGap;
  const reveal = lastOpt + Number(spec.reveal ?? 2.2);
  options.forEach((opt, i) => {
    const t = firstOpt + i * optGap;
    const cx = x0 + i * (optW + gap);
    const isAnswer = i === answerIdx;
    items.push(shapeItem(`quiz_o_${key}_${i}`, t, end - 0.3 - t, cx, oy, optW, optH, panel,
      isAnswer ? pink : accent, 22, { layer: 3.2, animIn: 'pop', fadeIn: 0.3, fadeOut: 0.2, strokeWidth: 4 }));
    const ostyle = bodyStyle(template, 32, ink, 1.3);
    const oitem = textItem(`quiz_o_t_${key}_${i}`, t + 0.1, end - 0.4 - t, opt, 0, 0, 0, ostyle,
      { layer: 4.3, animIn: 'fade', fadeIn: 0.25, fadeOut: 0.2 });
    oitem.xPercent = round((cx + optW / 2) / 19.2, 2);
    oitem.yPercent = round((oy + optH / 2) / 10.8, 2);
    oitem.widthPercent = round((optW - 20) / 19.2, 2);
    items.push(oitem);
    if (!isAnswer && reveal < end - 0.3 - t) {
      oitem.keyframes = [
        { id: `quiz_o_t_${key}_${i}_a`, time: 0, opacity: 1.0, easing: 'linear' },
        { id: `quiz_o_t_${key}_${i}_b`, time: round(Math.max(0.1, reveal - t)), opacity: 0.4, easing: 'linear' },
      ];
    }
  });
  if (answerIdx >= 0 && answerIdx < n) {
    const cx = x0 + answerIdx * (optW + gap);
    items.push(shapeItem(`quiz_hit_${key}`, reveal, end - 0.35 - reveal, cx - 8, oy - 8, optW + 16, optH + 16,
      'transparent', pink, 26, { layer: 3.9, animIn: 'pop', fadeIn: 0.15, fadeOut: 0.2, strokeWidth: 8 }));
    const markItem = textItem(`quiz_mark_${key}`, reveal, end - 0.35 - reveal, mark, 0, 0, 0,
      bodyStyle(template, 84, pink, 1.0), { layer: 4.5, animIn: 'pop', fadeIn: 0.1, fadeOut: 0.2 });
    markItem.xPercent = round((cx + optW - 30) / 19.2, 2);
    markItem.yPercent = round((oy + 26) / 10.8, 2);
    markItem.widthPercent = 10;
    items.push(markItem);
    if (spec.answerText) {
      items.push(textItem(`quiz_ans_${key}`, reveal + 0.2, end - 0.45 - reveal, String(spec.answerText),
        50, round((oy + optH + 130) / 10.8, 2), 76, markerStyle(template, 34, accent),
        { animIn: 'pop', layer: 4.3 }));
    }
  }
}

// ------------------------------------------------------- section content

function renderSectionContent(ctx: CompileCtx, section: Section): void {
  const { items, template, script } = ctx;
  const kind = section.kind;
  const start = section.start!;
  const duration = section.duration!;
  const end = section.end!;
  const key = section.key;
  const artDir = String(script.artDir ?? 'assets');
  const root = ctx.root;
  const lineTimes = section.lineTimes ?? [];
  const h = template.headings as Dict;
  const c = template.captions as Dict;
  const pal = template.palette as Dict;
  const technicalIntro = ((template.intro ?? {}) as Dict).style === 'technical';

  const artSrc = (src: string): string => {
    const p = path.resolve(root, src);
    return fs.existsSync(p) ? p : path.resolve(root, artDir, src);
  };

  if (kind === 'intro') {
    const introDur = Math.min(duration, 11.5);
    if (section.badge) {
      items.push(shapeItem('intro_badge', start, introDur, 760, 108, 400, 66,
        technicalIntro ? pal.panel ?? '#121a24' : '#fff0f6',
        technicalIntro ? pal.accent : '#ffb3cf',
        technicalIntro ? 3 : 33,
        { animIn: technicalIntro ? 'none' : 'pop' }));
      items.push(textItem('intro_badge_text', start, introDur, String(section.badge), 50, 13.1, 30,
        technicalIntro ? bodyStyle(template, 28, pal.accent, 1.0) : markerStyle(template, 32, pal.pink, 1.3, false),
        { animIn: technicalIntro ? 'none' : 'pop' }));
    }
    if (section.mainTitle) {
      const anim = (h.animation ?? {}) as Dict;
      // 長い見出しは 104px のままだと 2 行に折り返され、上下中央揃えの
      // おかげでバッジ/インセットと重なる。1 行に収まるサイズへ縮小する。
      const introTitle = String(section.mainTitle);
      const introCanvasW = (template.canvas as Dict).width as number;
      const introMaxPx = introCanvasW * 0.72 * 0.94; // 幅 72% × 安全マージン
      const introTitleSize = Math.min(104, Math.floor(introMaxPx / Math.max(1, introTitle.length)));
      items.push(textItem('main_title', start, Math.min(duration, 12.2), introTitle,
        50, 31.0, 72, markerStyle(template, introTitleSize, pal.accent, 1.24),
        {
          animation: (anim.type as string) || null,
          amplitude: Number(anim.amplitude ?? 4.5),
          speed: Number(anim.speed ?? 0.75),
          delay: Number(anim.delay ?? 0.06),
        }));
    }
    if (section.subtitle) {
      items.push(textItem('intro_subtitle', start + 0.35, Math.min(duration, 11.8), String(section.subtitle),
        50, 74.5, 70, bodyStyle(template, 38), { animIn: 'slide-up' }));
    }
    // Optional structure chips (e.g. P / I / D)
    const chips = (section.chips ?? []) as unknown[];
    if (chips.length) {
      const canvasW = (template.canvas as Dict).width as number;
      const canvasH = (template.canvas as Dict).height as number;
      const chipD = 112;
      const gap = 42;
      const totalW = chips.length * chipD + (chips.length - 1) * gap;
      const left = canvasW / 2 - totalW / 2;
      const chipY = (canvasH * Number(section.chipsYPercent ?? 50)) / 100 - chipD / 2;
      const colors = [pal.accent, pal.orange, pal.pink];
      chips.forEach((label, i) => {
        const chipX = left + i * (chipD + gap);
        const color = colors[i % colors.length];
        if (!technicalIntro) {
          items.push(shapeItem(`intro_chip_shadow_${i}`, start + 0.55 + i * 0.12, introDur,
            chipX + 8, chipY + 11, chipD, chipD, 'rgba(30,58,82,0.14)', undefined, 30,
            { layer: 3.6, shape: 'ellipse', animIn: 'pop', fadeIn: 0.18, fadeOut: 0.25 }));
        }
        items.push(shapeItem(`intro_chip_${i}`, start + 0.55 + i * 0.12, introDur,
          chipX, chipY, chipD, chipD,
          technicalIntro ? pal.panel ?? '#121a24' : color,
          technicalIntro ? color : null,
          technicalIntro ? 3 : 30,
          {
            layer: 3.7, shape: technicalIntro ? 'rectangle' : 'ellipse',
            rotation: technicalIntro ? 0 : -4 + i * 4,
            animIn: technicalIntro ? 'none' : 'zoom', fadeIn: 0.18, fadeOut: 0.25,
            strokeWidth: technicalIntro ? 3 : undefined,
          }));
        const chipStyle = bodyStyle(template, 58, technicalIntro ? color : pal.white, 1.0);
        chipStyle.fontFamily = (template.fonts as Dict).heading;
        chipStyle.fontWeight = '900';
        chipStyle.letterSpacing = 0;
        items.push(textItem(`intro_chip_text_${i}`, start + 0.6 + i * 0.12, Math.min(duration, 11.45),
          String(label), ((chipX + chipD / 2) / canvasW) * 100, ((chipY + chipD / 2) / canvasH) * 100,
          (chipD / canvasW) * 100, chipStyle,
          { animIn: technicalIntro ? 'none' : 'pop', fadeIn: 0.12, fadeOut: 0.2, layer: 3.8 }));
      });
    }
  } else if ((kind === 'chapter' || kind === 'summary') && section.title) {
    const sectionLabel = (template.sectionLabel ?? {}) as Dict;
    const technicalHeading = h.style === 'technical';
    const headingDuration = technicalHeading ? Math.min(duration, Number(h.duration ?? 5.4)) : duration;
    if (technicalHeading) {
      items.push(shapeItem(`heading_rule_${key}`, start, headingDuration, 128, 86, 5, 52, pal.accent,
        undefined, 1, { layer: 3.8, animIn: 'none', fadeIn: 0.3, fadeOut: 0.45 }));
    }
    if (sectionLabel.enabled) {
      const chMatch = /^ch(\d+)$/.exec(key);
      const defaultLabel = chMatch
        ? `${sectionLabel.prefix ?? 'CH'}${String(chMatch[1]).padStart(2, '0')}`
        : key.toUpperCase();
      const labelText = String(section.label ?? defaultLabel);
      const labelStyle = bodyStyle(template, Number(sectionLabel.fontSize ?? 20), String(sectionLabel.color ?? pal.accent), 1.0);
      labelStyle.fontFamily = (template.fonts as Dict).mono ?? (template.fonts as Dict).body;
      labelStyle.fontWeight = '700';
      labelStyle.letterSpacing = 2;
      labelStyle.strokeWidth = 0;
      labelStyle.outerStrokeWidth = 0;
      const labelItem = textItem(`section_label_${key}`, start, headingDuration, labelText,
        Number(sectionLabel.xPercent ?? 13.3), Number(sectionLabel.yPercent ?? 10.5), 10,
        labelStyle, { animIn: 'none', fadeIn: 0.3, fadeOut: 0.45 });
      labelItem.align = 'left';
      items.push(labelItem);
    }
    const anim = (h.animation ?? {}) as Dict;
    const headingStyle = technicalHeading
      ? bodyStyle(template, Number(h.size), pal.white, 1.1)
      : markerStyle(template, Number(h.size), pal.accent);
    const headingItem = textItem(`heading_${key}`, start, headingDuration, String(section.title),
      technicalHeading ? Number(h.xPercent ?? 44.6) : 50,
      Number(h.yPercent), technicalHeading ? 60 : 62, headingStyle,
      {
        animation: technicalHeading ? null : ((anim.type as string) || null),
        amplitude: Number(anim.amplitude ?? 3.2), speed: Number(anim.speed ?? 0.65),
        delay: Number(anim.delay ?? 0.05),
        animIn: technicalHeading ? 'none' : 'pop',
        fadeIn: technicalHeading ? 0.3 : 0.35,
        fadeOut: technicalHeading ? 0.45 : 0.25,
      });
    if (technicalHeading) headingItem.align = 'left';
    items.push(headingItem);
  }

  if (kind === 'summary' && section.formula) {
    const anim = (h.animation ?? {}) as Dict;
    items.push(textItem('summary_formula', start + 0.1, duration - 0.1, String(section.formula),
      50, 33.0, 66, markerStyle(template, 66, pal.accent),
      { animation: (anim.type as string) || null, amplitude: 3.5, speed: 0.8 }));
  }

  // ---- art blocks ----
  for (const [artIndex, rawArt] of ((section.art ?? []) as Dict[]).entries()) {
    let aStart = start + Number(rawArt.at ?? 0);
    let aEnd = end - Number(rawArt.until ?? 0);
    if (rawArt.fromLine !== undefined) {
      const f = Number(rawArt.fromLine);
      if (f - 1 < lineTimes.length) aStart = Math.max(aStart, lineTimes[f - 1][0] - 0.35);
    }
    if (rawArt.untilLine !== undefined) {
      const u = Number(rawArt.untilLine);
      if (u <= lineTimes.length) aEnd = Math.min(aEnd, lineTimes[u - 1][0] - 0.25);
    }
    if (String(rawArt.type ?? '').toLowerCase() === 'video') {
      placeVideo(items, `art_${key}_${artIndex}`, aStart, aEnd - aStart, { ...rawArt, artDirFallback: artDir }, root);
      continue;
    }
    const layout = String(rawArt.layout ?? '');
    const profile = (layout && ((template.diagram as Dict | undefined)?.profiles as Dict | undefined)?.[layout] as Dict) || {};
    const spec: Dict = { ...profile };
    for (const k of ['x', 'y', 'w', 'h', 'rotate', 'blur', 'blurIn', 'opacity', 'camera', 'fadeIn', 'fadeOut', 'coords']) {
      if (rawArt[k] !== undefined) spec[k] = rawArt[k];
    }
    spec.layer = Number(rawArt.layer ?? profile.layer ?? 3.2);
    spec.animIn = String(rawArt.animIn ?? profile.animIn ?? 'pop');
    placeImage(items, `art_${key}_${artIndex}`, aStart, aEnd - aStart, String(rawArt.src), spec, template, artDir, root);
  }

  // ---- section components ----
  renderFactCard(items, section, template);
  renderSteps(items, section, template);
  renderQuiz(items, section, template);

  if (section.caption) {
    let capStart = start + 0.4;
    const capEnd = end - 0.4;
    const captionAt = (section.captionAt ?? {}) as Dict;
    if (captionAt.fromLine !== undefined && lineTimes.length) {
      const f = Number(captionAt.fromLine);
      if (f - 1 < lineTimes.length) capStart = lineTimes[f - 1][0] - 0.25;
    }
    items.push(textItem(`caption_${key}`, capStart, capEnd - capStart, String(section.caption),
      Number(c.yPercent !== undefined ? 50 : 50), Number(c.yPercent ?? 56), 56, bodyStyle(template, Number(c.size ?? 30)),
      { animIn: String(c.animIn ?? 'pop') }));
  }

  if (kind === 'outro') {
    if (section.mainTitle) {
      const anim = (h.animation ?? {}) as Dict;
      items.push(textItem('outro_thanks', start, duration, String(section.mainTitle),
        50, 29.0, 76, markerStyle(template, 66, pal.accent),
        { animation: (anim.type as string) || null, amplitude: 3.0, speed: 0.7 }));
    }
    if (section.credits) {
      const plateX = 470;
      const plateW = 980;
      const plateY = 475;
      const plateH = 238;
      items.push(shapeItem('outro_credits_shadow', start + 0.15, duration - 0.15,
        plateX + (technicalIntro ? 7 : 14), plateY + (technicalIntro ? 9 : 18), plateW, plateH,
        technicalIntro ? 'rgba(0,0,0,0.42)' : 'rgba(30,58,82,0.12)',
        undefined, technicalIntro ? 3 : 34, { layer: 3.3, animIn: technicalIntro ? 'none' : 'pop', fadeIn: 0.3, fadeOut: 0.25 }));
      items.push(shapeItem('outro_credits_plate', start + 0.15, duration - 0.15, plateX, plateY, plateW, plateH,
        technicalIntro ? pal.panel ?? '#121a24' : pal.white,
        technicalIntro ? pal.accent : pal.grid,
        technicalIntro ? 3 : 34, { layer: 3.4, animIn: technicalIntro ? 'none' : 'pop', fadeIn: 0.3, fadeOut: 0.25, strokeWidth: 3 }));
      items.push(shapeItem('outro_credits_bar', start + 0.25, duration - 0.25, plateX + 30, plateY + 43, 8, plateH - 86,
        technicalIntro ? pal.accent : pal.orange, undefined, technicalIntro ? 1 : 4,
        { layer: 3.5, animIn: technicalIntro ? 'none' : 'slide-left', fadeIn: 0.3, fadeOut: 0.2 }));
      const labelStyle = bodyStyle(template, 20, pal.accent, 1.0);
      labelStyle.fontWeight = '900';
      labelStyle.letterSpacing = 5;
      items.push(textItem('outro_credits_label', start + 0.25, duration - 0.25, 'CREDITS',
        50, 48.6, 30, labelStyle, { animIn: 'fade', fadeIn: 0.3, fadeOut: 0.2, layer: 4 }));
      items.push(textItem('outro_credits', start + 0.3, duration - 0.3, String(section.credits),
        50, 59.0, 72, bodyStyle(template, 27, pal.caption, 1.55), { animIn: 'slide-up' }));
    }
  }
}

// ------------------------------------------------------------- background

function renderBackground(ctx: CompileCtx, total: number): void {
  const { items, template, script } = ctx;
  const artDir = String(script.artDir ?? 'assets');
  const layers = ((template.background ?? {}) as Dict).layers as Dict[] | undefined;
  (layers ?? []).forEach((layer, index) => {
    const src = String(layer.src);
    let p = path.resolve(ctx.root, src);
    if (!fs.existsSync(p)) p = path.resolve(ctx.root, artDir, src);
    if (!fs.existsSync(p)) {
      log(`[bg] skip missing layer: ${src}`);
      return;
    }
    const item = imageItem(`bg_${index}`, 0, total, p, 0, 0, 1920, 1080,
      index, 0, 0, 'none', Number(layer.opacity ?? 1));
    if (layer.kenBurns) {
      item.keyframes = [
        { id: `bg_${index}_a`, time: 0, scale: 1.0, easing: 'linear' },
        { id: `bg_${index}_b`, time: round(total), scale: 1.0 + Number(layer.kenBurns) },
      ];
    }
    if (layer.breathe) {
      item.keyframes = [
        { id: `bg_${index}_a`, time: 0, opacity: Number(layer.opacity ?? 1) - Number(layer.breathe) / 2, scale: 1.0, easing: 'linear' },
        { id: `bg_${index}_b`, time: round(total * 0.5), opacity: Math.min(1.0, Number(layer.opacity ?? 1) + Number(layer.breathe) / 2), scale: 1.03 },
        { id: `bg_${index}_c`, time: round(total), opacity: Number(layer.opacity ?? 1), scale: 1.0 },
      ];
    }
    if (layer.twinkle) {
      item.keyframes = [
        { id: `bg_${index}_a`, time: 0, opacity: 0.25, easing: 'linear' },
        { id: `bg_${index}_b`, time: round(total * 0.33), opacity: 0.65 },
        { id: `bg_${index}_c`, time: round(total * 0.66), opacity: 0.3 },
        { id: `bg_${index}_d`, time: round(total), opacity: 0.55 },
      ];
    }
    items.push(item);
  });
}

function renderHudFrame(ctx: CompileCtx, total: number): void {
  const { items, template } = ctx;
  const hud = (template.hudFrame ?? {}) as Dict;
  if (!hud.enabled) return;
  const width = (template.canvas as Dict).width as number;
  const height = (template.canvas as Dict).height as number;
  const color = String(hud.color ?? (template.palette as Dict).accent ?? '#0f8b8d');
  const margin = Number(hud.margin ?? 36);
  const tick = Number(hud.tick ?? 64);
  const sw = Number(hud.strokeWidth ?? 5);
  const opacity = Number(hud.opacity ?? 0.55);
  const corners: Array<[number, number, number, number]> = [
    [margin, margin, 1, 1],
    [width - margin, margin, -1, 1],
    [margin, height - margin, 1, -1],
    [width - margin, height - margin, -1, -1],
  ];
  corners.forEach(([cx, cy, sx, sy], i) => {
    items.push(shapeItem(`hud_${i}_h`, 0, total, Math.min(cx, cx + sx * tick), cy - sw / 2, tick, 0,
      'transparent', color, 30, { layer: 4.9, shape: 'line', animIn: 'none', fadeIn: 0.5, fadeOut: 0.5, strokeWidth: sw, opacity }));
    items.push(shapeItem(`hud_${i}_v`, 0, total, cx - sw / 2, Math.min(cy, cy + sy * tick), 0, tick,
      'transparent', color, 30, { layer: 4.9, shape: 'line', animIn: 'none', fadeIn: 0.5, fadeOut: 0.5, strokeWidth: sw, opacity }));
  });
}

/** 製図っぽい幾何パーツ（クロスヘア + 縁のスケール目盛り）。template.hudExtras で制御。 */
function renderHudExtras(ctx: CompileCtx, total: number): void {
  const { items, template } = ctx;
  const cfg = (template.hudExtras ?? {}) as Dict;
  if (!cfg.enabled) return;
  const width = (template.canvas as Dict).width as number;
  const height = (template.canvas as Dict).height as number;
  const color = String(cfg.color ?? (template.palette as Dict).accent ?? '#0f8b8d');
  const opacity = Number(cfg.opacity ?? 0.35);
  const sw = Number(cfg.strokeWidth ?? 3);

  // ブループリント風の十字マーカー（+）。図面の基準点っぽさを出す。
  const size = Number(cfg.crosshairSize ?? 22);
  (cfg.crosshairs ?? []).forEach(([cx, cy]: [number, number], j: number) => {
    items.push(shapeItem(`hudx_${j}_h`, 0, total, cx - size / 2, cy, size, 0,
      'transparent', color, 30, { layer: 4.8, shape: 'line', animIn: 'none', fadeIn: 0.5, fadeOut: 0.5, strokeWidth: sw, opacity }));
    items.push(shapeItem(`hudx_${j}_v`, 0, total, cx, cy - size / 2, 0, size,
      'transparent', color, 30, { layer: 4.8, shape: 'line', animIn: 'none', fadeIn: 0.5, fadeOut: 0.5, strokeWidth: sw, opacity }));
  });

  // 縁のスケール目盛り。minor を等間隔に並べ、major だけ長くする。
  const ruler = (cfg.ruler ?? {}) as Dict;
  if (ruler.side) {
    const every = Number(ruler.every ?? 120);
    const major = Number(ruler.major ?? 4);
    const length = Number(ruler.length ?? 18);
    const side = String(ruler.side);
    let n = 0;
    if (side === 'bottom' || side === 'top') {
      const inset = Number(ruler.inset ?? 26);
      const y = side === 'bottom' ? height - inset : inset;
      for (let x = Number(ruler.from ?? 90); x <= width - Number(ruler.from ?? 90); x += every) {
        const isMajor = n % major === 0;
        const ln = length * (isMajor ? 1.7 : 1.0);
        items.push(shapeItem(`rud_${n}`, 0, total, x, y - ln / 2, 0, ln,
          'transparent', color, 30, {
            layer: 4.8, shape: 'line', animIn: 'none', fadeIn: 0.5, fadeOut: 0.5,
            strokeWidth: sw, opacity: opacity * (isMajor ? 1.25 : 1.0),
          }));
        n += 1;
      }
    } else { // left / right
      const x = side === 'right' ? width - Number(ruler.inset ?? 26) : Number(ruler.inset ?? 26);
      for (let y = Number(ruler.from ?? 90); y <= height - Number(ruler.from ?? 90); y += every) {
        const isMajor = n % major === 0;
        const ln = length * (isMajor ? 1.7 : 1.0);
        items.push(shapeItem(`rud_${n}`, 0, total, x - ln / 2, y, ln, 0,
          'transparent', color, 30, {
            layer: 4.8, shape: 'line', animIn: 'none', fadeIn: 0.5, fadeOut: 0.5,
            strokeWidth: sw, opacity: opacity * (isMajor ? 1.25 : 1.0),
          }));
        n += 1;
      }
    }
  }
}

function renderChapterRail(ctx: CompileCtx, sections: Section[], total: number): void {
  const { items, template } = ctx;
  const cfg = (template.chapterRail ?? {}) as Dict;
  if (!cfg.enabled) return;
  const kinds = (cfg.includeKinds ?? ['chapter', 'summary']) as string[];
  const chapters = sections.filter((s) => kinds.includes(s.kind));
  if (!chapters.length) return;
  const canvasW = (template.canvas as Dict).width as number;
  const pal = template.palette as Dict;
  const railX = Number(cfg.x ?? 1360);
  const railY = Number(cfg.y ?? 58);
  const railW = Number(cfg.width ?? 420);
  const railH = Number(cfg.height ?? 4);
  const gap = Number(cfg.gap ?? 8);
  const segmentW = (railW - gap * (chapters.length - 1)) / chapters.length;
  const accent = String(cfg.color ?? pal.accent);
  const track = String(cfg.trackColor ?? 'rgba(143,169,189,0.22)');
  chapters.forEach((section, index) => {
    const start = section.start! + Number(cfg.leadIn ?? 0.25);
    const duration = Math.max(0.2, section.end! - start - 0.2);
    for (let segment = 0; segment < chapters.length; segment++) {
      const active = segment === index;
      const completed = segment < index;
      items.push(shapeItem(`chapter_rail_${section.key}_${segment}`, start, duration,
        railX + segment * (segmentW + gap), railY, segmentW, railH,
        active || completed ? accent : track, undefined, railH / 2,
        { layer: 4.65, animIn: 'none', fadeIn: 0.3, fadeOut: 0.3, opacity: active ? 1.0 : completed ? 0.42 : 0.7 }));
    }
    const chMatch = /^ch(\d+)$/.exec(section.key);
    const tag = chMatch ? `CH${String(chMatch[1]).padStart(2, '0')}` : section.key.toUpperCase();
    let label = `${tag} ${String(index + 1).padStart(2, '0')}/${String(chapters.length).padStart(2, '0')}`;
    if (cfg.showTitle !== false) label += `  ${String(section.railLabel ?? section.title ?? section.key)}`;
    const labelStyle = bodyStyle(template, Number(cfg.fontSize ?? 18), String(cfg.textColor ?? pal.caption ?? '#8fa9bd'), 1.0, '700');
    labelStyle.letterSpacing = 1;
    labelStyle.strokeWidth = 0;
    labelStyle.outerStrokeWidth = 0;
    const labelItem = textItem(`chapter_rail_label_${section.key}`, start, duration, label,
      ((railX + railW / 2) / canvasW) * 100, Number(cfg.labelYPercent ?? 9.2),
      (railW / canvasW) * 100, labelStyle, { animIn: 'none', fadeIn: 0.3, fadeOut: 0.3, layer: 4.7 });
    labelItem.align = 'right';
    items.push(labelItem);
  });
}

// --------------------------------------------------------------- compile

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const arg = (name: string): string | undefined => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const scriptPath = path.resolve(expandHome(arg('script') ?? ''));
  const root = path.dirname(scriptPath);
  const preset = arg('preset');
  const templateArg = arg('template');
  const outPath = path.resolve(expandHome(arg('out') ?? scriptPath.replace(/_script\.yaml$/, '_ts.voix.yaml')));

  const script = yamlParse(fs.readFileSync(scriptPath, 'utf8')) as Dict;
  const artDir = String(script.artDir ?? 'assets');

  // ---- template + profiles ----
  let template: Dict | null = null;
  let profiles: Dict = {};
  if (preset) {
    const base = path.join(root, 'presets', preset);
    if (!fs.existsSync(base)) throw new Error(`Preset not found: ${base}`);
    const tplPath = path.join(base, 'template.yaml');
    if (fs.existsSync(tplPath)) template = yamlParse(fs.readFileSync(tplPath, 'utf8'));
    profiles = loadProfiles(path.join(root, 'characters', 'profiles.yaml'));
    const presetChars = path.join(base, 'characters.yaml');
    if (fs.existsSync(presetChars)) profiles = { ...profiles, ...loadProfiles(presetChars) };
  } else if (templateArg) {
    template = yamlParse(fs.readFileSync(path.resolve(expandHome(templateArg)), 'utf8'));
    profiles = loadProfiles(path.join(root, 'characters', 'profiles.yaml'));
  } else {
    throw new Error('--template or --preset required');
  }

  // Script-level block overrides (deep merge).
  for (const block of ['voice', 'sound', 'telop', 'captions', 'headings', 'subtitle', 'background',
    'diagram', 'hudFrame', 'hudExtras', 'sectionLabel', 'chapterRail', 'intro', 'seText',
    'reactPresets', 'subtitlePresets', 'telopPresets']) {
    if (isDict(script[block])) {
      if (!isDict(template![block])) template![block] = {};
      deepMerge(template![block] as Dict, script[block] as Dict);
    }
  }
  if (isDict(script.characterStyle)) {
    if (!isDict(template!.characters)) template!.characters = {};
    deepMerge(template!.characters as Dict, script.characterStyle as Dict);
  }
  // チャンネル preset + 作品固有の react プリセットを差し替え/追加できる
  // （Python と同じく template.reactPresets を基底テーブルに deep merge する）
  for (const [key, preset] of Object.entries((template!.reactPresets ?? {}) as Dict)) {
    if (isDict(preset)) {
      REACT_PRESETS[String(key)] = deepMerge({ ...(REACT_PRESETS[String(key)] ?? {}) }, preset);
    }
  }

  // ---- cast ----
  const overrides = new Map<string, Dict>();
  for (const c of (script.characters ?? []) as Dict[]) {
    if (isDict(c) && c.id) overrides.set(String(c.id), c);
  }
  const cast = (script.cast as string[] | undefined) ?? [...overrides.keys()];
  const resolved: Dict[] = [];
  for (const cid of cast) {
    const id = String(cid);
    const o = overrides.get(id);
    const base = profiles[id] ?? {};
    if (o) resolved.push({ ...structuredClone(base), ...o });
    else if (profiles[id]) resolved.push(structuredClone(profiles[id]));
    else throw new Error(`Unknown character id in cast: ${id} (not in profiles or script characters)`);
  }
  const charsByAlias = new Map<string, Dict>();
  for (const c of resolved) {
    charsByAlias.set(String(c.id), c);
    const aliases = (c.alias ?? []) as string[];
    for (const a of Array.isArray(aliases) ? aliases : [aliases]) charsByAlias.set(String(a), c);
  }
  const characters = resolved.map((c) => buildCharacter(template!, c, root));

  // ---- voice timing + items ----
  const jobDir = fs.mkdtempSync(path.join(os.tmpdir(), 'voix-compile-'));
  const cacheDir = path.join(root, String(script.cacheDir ?? '.voix-cache'));
  const sections = (script.sections ?? []) as Section[];
  const totalLines = sections.reduce((sum, s) => sum + (s.lines?.length ?? 0), 0);

  const items: Dict[] = [];
  const markers: Dict[] = [];
  let voiceIndex = 0;
  let cursor = 0.0;
  const v = (template!.voice ?? {}) as Dict;
  const sectionGap = Number(v.sectionGap ?? 0.4);
  const firstLineDelay = Number(v.firstLineDelay ?? 0.6);
  const defaultPause = Number(v.defaultPause ?? 0.34);

  for (const [sectionIndex, section] of sections.entries()) {
    const lines = section.lines ?? [];
    const sectionStart = sectionIndex === 0 ? 0.0 : cursor + sectionGap;
    let lineCursor = sectionIndex === 0 ? 0.85 : sectionStart + firstLineDelay;
    section.start = sectionStart;
    section.lineTimes = [];
    if (!lines.length && section.duration !== undefined) {
      section.end = sectionStart + Math.max(0.8, Number(section.duration));
      section.duration = section.end - sectionStart;
      cursor = section.end;
      markers.push({
        id: `chapter_${section.key}`, time: round(sectionStart),
        label: String(section.title ?? section.mainTitle ?? section.key), color: '#7cc7ff',
      });
      continue;
    }
    for (const line of lines) {
      const who = String(line.who);
      const char = charsByAlias.get(who);
      if (!char) throw new Error(`Unknown speaker: ${who}`);
      const speed = Math.max(50, Math.min(300, roundInt(Number(char.speed ?? 1.0) * 100)));
      voiceIndex += 1;
      const rawText = String(line.text);
      const spoken = getTtsSpokenText(rawText);
      const display = getSubtitleDisplayText(rawText);
      const voiceItem = {
        id: `voice_${String(voiceIndex).padStart(2, '0')}`, type: 'voice', layer: 2,
        startTime: round(lineCursor), duration: 0,
        name: `${who}: ${display.slice(0, 26)}`, characterId: String(char.id),
        text: spoken, expression: String(line.expr ?? 'default'),
        speedScale: line.speed ? Number(line.speed) : Number(char.speed ?? 1.0),
        volumeScale: 1,
      } as unknown as VoiceItem;
      const characterForTts = characters.find((c) => c.id === char.id)!;
      await synthesizeVoice(voiceItem, characterForTts, voiceIndex, jobDir, cacheDir);
      const duration = Math.max(0.2, voiceItem.duration);
      const item = voiceItem as unknown as Dict;
      item.duration = round(duration, 4);
      if (display !== spoken) item.subtitleText = display;
      const subCfg = (template!.subtitle ?? {}) as Dict;
      if (subCfg.phrases) {
        const cues = subtitleCues(spoken, display, duration, Number(subCfg.maxPhraseChars ?? 32));
        if (cues.length) item.subtitleCues = cues;
      }
      if (['shock', 'trouble'].includes(String(item.expression))) item.anim = 'pop';
      const expressions = expressionTimeline(line.expressionTimeline, duration);
      if (expressions.length) item.expressionTimeline = expressions;

      // Per-line subtitle override
      const sub = line.subtitle;
      if (isDict(sub)) {
        const so: Dict = {};
        if (sub.preset) {
          const merged = subtitleStyle(template!, char, sub) as Dict;
          const baseStyle = subtitleStyle(template!, char) as Dict;
          for (const [k, val] of Object.entries(merged)) {
            if (k === 'bubble') continue;
            if (val !== (baseStyle as Dict)[k]) so[k] = val;
          }
          const mb = (merged.bubble ?? {}) as Dict;
          const bb = (baseStyle.bubble ?? {}) as Dict;
          if (mb.enabled !== bb.enabled) so.bubbleEnabled = Boolean(mb.enabled);
          if (mb.borderColor !== bb.borderColor) so.bubbleBorderColor = String(mb.borderColor);
          const tailM = (mb.tail as Dict | undefined)?.side;
          const tailB = (bb.tail as Dict | undefined)?.side;
          if (tailM !== tailB) so.bubbleTail = String(tailM ?? 'none');
        } else {
          if ('size' in sub) so.fontSize = Number(sub.size);
          if ('fontSize' in sub) so.fontSize = Number(sub.fontSize);
          if ('color' in sub) so.textColor = String(sub.color);
          if ('textColor' in sub) so.textColor = String(sub.textColor);
          if ('bubble' in sub) so.bubbleEnabled = Boolean(sub.bubble);
          if ('tail' in sub) so.bubbleTail = String(sub.tail);
          if ('border' in sub) so.bubbleBorderColor = String(sub.border);
          for (const k of ['lineHeight', 'letterSpacing', 'yOffsetPercent', 'xOffsetPercent',
            'maxWidthPercent', 'strokeWidth', 'outerStrokeWidth', 'shadowBlur', 'shadowOffsetY']) {
            if (k in sub) so[k] = Number(sub[k]);
          }
          for (const k of ['strokeColor', 'outerStrokeColor', 'bgStyle', 'bgColor', 'rubyDisplay',
            'fontWeight', 'align', 'shadowColor']) {
            if (k in sub) so[k] = String(sub[k]);
          }
          if ('hasShadow' in sub) so.hasShadow = Boolean(sub.hasShadow);
        }
        if (Object.keys(so).length) item.subtitleOverride = so;
      } else if (isDict(line.subtitleOverride)) {
        item.subtitleOverride = line.subtitleOverride;
      }

      // ---- react ----
      const react = line.react ? String(line.react) : null;
      if (react) {
        const preset = REACT_PRESETS[react] ?? REACT_PRESETS.pop;
        item.anim = preset.anim;
        if (preset.expr) item.expression = preset.expr;
        if (preset.burst) {
          const [cx, cy] = charScreenCenter(template!, char, root);
          const burstW = 560;
          items.push({
            id: `burst_${String(voiceIndex).padStart(2, '0')}`, type: 'shape', shape: 'burst',
            layer: 3, startTime: round(lineCursor - 0.05),
            duration: round(Math.min(1.0, duration)), name: `react:${react}`,
            x: roundInt(cx - burstW / 2), y: roundInt(cy - burstW / 2),
            width: burstW, height: burstW,
            fillColor: 'rgba(0,0,0,0)', strokeColor: preset.burstColor,
            strokeWidth: 7, opacity: 0.92, fadeIn: 0.05, fadeOut: 0.3, animIn: 'pop', animOut: 'fade',
          });
        }
        if (preset.flash) {
          items.push(shapeItem(`flash_${String(voiceIndex).padStart(2, '0')}`, lineCursor - 0.02, 0.18,
            0, 0, (template!.canvas as Dict).width as number, (template!.canvas as Dict).height as number,
            'rgba(255,255,255,0.62)', undefined, 0, { layer: 6, animIn: 'fade', fadeIn: 0, fadeOut: 0.16 }));
        }
        if (['punch', 'shake'].includes(String(preset.anim))) {
          item.keyframes = [
            { id: `react_${String(voiceIndex).padStart(2, '0')}_a`, time: 0, scale: 1.16, easing: 'ease-out' },
            { id: `react_${String(voiceIndex).padStart(2, '0')}_b`, time: 0.18, scale: 1.04 },
            { id: `react_${String(voiceIndex).padStart(2, '0')}_c`, time: round(Math.max(0.5, Math.min(1.0, duration * 0.7))), scale: 1.0 },
          ];
        }
        if (preset.se) {
          items.push(audioItem(`se_react_${String(voiceIndex).padStart(2, '0')}`, lineCursor + 0.02,
            Number(preset.seDur ?? 0.5), path.resolve(root, String(script.artDir ?? 'assets'), String(preset.se)),
            Number(preset.seVol ?? 0.22)));
        }
      }

      // ---- telop ----
      if (line.telop) {
        let tp: Dict = isDict(line.telop) ? { ...line.telop } : { text: String(line.telop) };
        const presetName = String(tp.preset ?? '');
        if (presetName) {
          const telopPreset = ((template!.telopPresets ?? {}) as Dict)[presetName];
          if (!isDict(telopPreset)) throw new Error(`Unknown telop preset '${presetName}' on voice ${voiceIndex}`);
          const merged = structuredClone(telopPreset);
          deepMerge(merged, Object.fromEntries(Object.entries(tp).filter(([k]) => k !== 'preset')));
          tp = merged;
        }
        buildTelop(items, `telop_${String(voiceIndex).padStart(2, '0')}`,
          lineCursor + Number(tp.at ?? 0.18), Math.max(0.8, duration - Number(tp.at ?? 0.18)),
          String(tp.text), tp, template!, String(script.artDir ?? 'assets'), root);
      }
      if (line.img) buildLineImage(items, `img_${String(voiceIndex).padStart(2, '0')}`, lineCursor, duration,
        isDict(line.img) ? line.img : { src: String(line.img) }, template!, root, artDir);
      let seText = line.seText;
      if (!seText && react && REACT_PRESETS[react]?.seText) seText = REACT_PRESETS[react].seText;
      if (seText) {
        buildSeText(items, `setext_${String(voiceIndex).padStart(2, '0')}`, lineCursor + 0.05, duration,
          seText, template!, root, artDir);
      }
      items.push(item);
      section.lineTimes!.push([lineCursor, duration]);
      if (process.env.VOIX_DEBUG_CURSOR) {
        log(`CURSOR v=${voiceIndex} start=${lineCursor} dur=${duration} pause=${Number(line.pause ?? defaultPause)}`);
      }
      lineCursor += duration + Number(line.pause ?? defaultPause);
    }
    section.end = lineCursor + 0.45;
    section.duration = section.end - sectionStart;
    cursor = section.end;
    markers.push({
      id: `chapter_${section.key}`, time: round(sectionStart),
      label: String(section.title ?? section.key), color: '#7cc7ff',
    });
  }

  const total = round(cursor + 1.2);
  const canvas = template!.canvas as Dict;

  const ctx: CompileCtx = { script, template: template!, profiles, root, items, markers, voiceIndex, totalLines };
  renderSectionContentAll(ctx, sections);
  renderBackground(ctx, total);
  renderHudFrame(ctx, total);
  renderHudExtras(ctx, total);
  renderChapterRail(ctx, sections, total);

  // ---- sound ----
  const sound = (template!.sound ?? {}) as Dict;
  if (sound.bgm) {
    const bgm = sound.bgm as Dict;
    items.push(audioItem('bgm', 0, total, path.resolve(root, String(script.artDir ?? 'assets'), String(bgm.src)),
      Number(bgm.volume), true, Number(bgm.fadeIn ?? 1.5), Number(bgm.fadeOut ?? 4.0)));
  }
  for (const rule of (sound.rules ?? []) as Dict[]) {
    for (const section of sections) {
      const on = String(rule.on);
      const applies = on === 'section'
        ? !['intro', 'outro', 'summary'].includes(section.kind)
        : on === section.kind;
      if (!applies) continue;
      const offset = on === 'intro' ? 0.15 : ['summary', 'outro'].includes(on) ? 0.05 : 0.0;
      items.push(audioItem(`se_${section.key}_${on}`, section.start! + offset,
        Number(rule.duration ?? 0.4), path.resolve(root, String(script.artDir ?? 'assets'), String(rule.src)),
        Number(rule.volume ?? 0.15)));
    }
  }

  // ---- timeline + project shell ----
  const timeline: Dict = {
    duration: total, fps: canvas.overlayFps,
    width: canvas.width, height: canvas.height,
    backgroundColor: canvas.backgroundColor,
    overlayFps: canvas.overlayFps,
    videoVolume: 1, videoSpeed: 1, videoOffset: 0, videoFit: 'cover',
    ducking: { enabled: true, level: 0.22, attack: 0.15, release: 0.45 },
    loudness: { enabled: true, target: -16 },
  };
  const videoRule = (script.video ?? template!.video) as Dict | undefined;
  if (videoRule) {
    const src = String(videoRule.src ?? '').trim();
    if (!src) throw new Error('video: block needs a src');
    let vpath = path.resolve(root, src);
    if (!fs.existsSync(vpath)) vpath = path.resolve(root, String(script.artDir ?? 'assets'), src);
    if (!fs.existsSync(vpath)) throw new Error(`video src not found: ${vpath}`);
    timeline.videoPath = vpath;
    timeline.videoVolume = Number(videoRule.volume ?? 0);
    timeline.videoSpeed = Number(videoRule.speed ?? 1);
    timeline.videoOffset = Number(videoRule.offset ?? 0);
    timeline.videoFit = String(videoRule.fit ?? 'cover');
    log(`Background video: ${vpath} (volume ${timeline.videoVolume})`);
  }

  const project = {
    format: 'voix-project', version: '1.1.0',
    name: script.name ?? path.basename(outPath),
    timeline,
    characters,
    items,
    markers,
    notes: script.notes ?? '',
  };
  fs.writeFileSync(outPath, yamlStringify(project, { sortMapEntries: false }), 'utf8');
  log(`Wrote ${outPath}: ${voiceIndex} voices, ${items.length} items, ${total.toFixed(2)}s`);
  for (const m of markers) log(`  ${(m.time as number).toFixed(2).padStart(7)}s  ${m.label}`);
  fs.rmSync(jobDir, { recursive: true, force: true });
}

/** Wrapper mirroring Python's call to render_section_content per section. */
function renderSectionContentAll(ctx: CompileCtx, sections: Section[]): void {
  for (const section of sections) {
    renderSectionContent(ctx, section);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
