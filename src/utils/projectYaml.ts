import YAML from 'yaml';
import {
  Character,
  ItemAnimation,
  Marker,
  ShapeKind,
  SubtitleBubbleStyle,
  SubtitleStyle,
  TextCharAnimation,
  TextItem,
  TimelineItem,
  TrackState,
  VoixProject,
  VoiceItem,
} from '../types';
import { DEFAULT_DUCKING, normalizeDucking } from './audioDucking';
import {
  DEFAULT_BACKGROUND_MOTION_AMOUNT,
  normalizeBackgroundMotion,
  normalizeBackgroundMotionAmount,
} from './backgroundMotion';
import { normalizeKeyframes } from '../render/keyframes';
import { normalizeExpressionTimeline } from './expressionTimeline';

/** Normalize loudness settings defensively (invalid input falls back to -16 LUFS, off). */
function normalizeLoudness(raw: unknown): { enabled: boolean; target: number } {
  const rec = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const target = Number(rec.target);
  return {
    enabled: Boolean(rec.enabled),
    target: Number.isFinite(target) ? Math.max(-40, Math.min(-8, target)) : -16,
  };
}
import { normalizeItemEffects } from '../render/itemEffects';
import { normalizeBlendMode } from '../render/blendModes';

export const PROJECT_FORMAT = 'voix-project';
export const PROJECT_VERSION = '1.1.0';

export const DEFAULT_SUBTITLE_STYLE: SubtitleStyle = {
  textColor: '#ffffff',
  fontSize: 60,
  fontFamily: "'Zen Kaku Gothic New', 'Noto Sans JP', 'Google Sans', sans-serif",
  fontWeight: '900',
  strokeColor: '#08090c',
  strokeWidth: 10,
  outerStrokeColor: '#3b82f6',
  outerStrokeWidth: 18,
  hasShadow: true,
  shadowColor: 'rgba(0, 0, 0, 0.95)',
  shadowBlur: 14,
  shadowOffsetY: 6,
  letterSpacing: 2,
  bgStyle: 'none',
  yOffsetPercent: 10,
  // 読み注記は字幕に表示しないのが既定（音声は text 側で読む）。'above' は明示指定時のみ。
  rubyDisplay: 'hidden',
};

export const DEFAULT_TRACKS: TrackState[] = [
  { id: 'video', name: 'Video', visible: true, locked: false, muted: false },
  { id: 'character', name: 'Characters', visible: true, locked: false, muted: false },
  { id: 'voice', name: 'Voice / Captions', visible: true, locked: false, muted: false },
  { id: 'text', name: 'Text / Telop', visible: true, locked: false, muted: false },
  { id: 'image', name: 'Images', visible: true, locked: false, muted: false },
  { id: 'shape', name: 'Shapes', visible: true, locked: false, muted: false },
  { id: 'audio', name: 'BGM / SE', visible: true, locked: false, muted: false },
];

export function createEmptyProject(name = 'Untitled Project'): VoixProject {
  return {
    formatVersion: '1.1.0',
    name,
    timeline: {
      duration: 15,
      fps: 30,
      width: 1920,
      height: 1080,
      backgroundColor: '#0f0f11',
      overlayFps: 15,
      videoVolume: 1,
      videoSpeed: 1,
      videoOffset: 0,
      videoFit: 'contain',
      videoMotion: 'none',
      videoMotionAmount: DEFAULT_BACKGROUND_MOTION_AMOUNT,
      ducking: { ...DEFAULT_DUCKING },
      loudness: { enabled: false, target: -16 },
    },
    characters: [],
    items: [],
    tracks: DEFAULT_TRACKS.map((t) => ({ ...t })),
  };
}

export function computeProjectDuration(items: TimelineItem[], videoDuration = 0): number {
  const itemEnd = items.reduce((max, item) => Math.max(max, item.startTime + item.duration), 0);
  return Math.max(10, Math.round(Math.max(videoDuration, itemEnd + 0.4) * 100) / 100);
}

function stripVolatileItemFields(item: TimelineItem): TimelineItem {
  if (item.type === 'voice') {
    const {
      audioBlob: _blob,
      audioBlobUrl: _url,
      isSynthesizing: _synthesizing,
      ...rest
    } = item;
    return rest as TimelineItem;
  }
  if (item.type === 'audio') {
    const { audioBlob: _blob, ...rest } = item;
    return rest as TimelineItem;
  }
  return item;
}

export function sanitizeProject(project: VoixProject): VoixProject {
  return {
    ...project,
    formatVersion: '1.1.0',
    items: project.items.map(stripVolatileItemFields),
  };
}

export function projectToYaml(project: VoixProject): string {
  const clean = sanitizeProject(project);
  const body = {
    format: PROJECT_FORMAT,
    version: PROJECT_VERSION,
    name: clean.name,
    timeline: clean.timeline,
    tracks: clean.tracks,
    characters: clean.characters,
    items: clean.items,
    ...(clean.markers && clean.markers.length > 0 ? { markers: clean.markers } : {}),
    ...(clean.notes ? { notes: clean.notes } : {}),
  };
  const header = [
    '# ============================================================',
    '# Voix project file (Yukkuri movie studio)',
    '#',
    '# - Edit dialogue in the script panel, or edit this YAML by hand.',
    '# - `items` is the authoritative timeline. `voice` items carry text,',
    '#   expression, speed, pitch and a stable audioKey cache reference.',
    '# - Line comments and key order are preserved by the app on save.',
    '# ============================================================',
    '',
  ].join('\n');
  return header + YAML.stringify(body, { indent: 2, lineWidth: 0 });
}

/**
 * Serialize one or more timeline items to a YAML clipboard snippet.
 * The result is lossless (all non-volatile fields) and pastes back into the
 * timeline with Ctrl+Shift+V, so YAML becomes a first-class editing surface:
 * copy an item, tweak it by hand, paste as a new item.
 */
export function itemsToYamlSnippet(items: TimelineItem[]): string {
  const clean = items.map(stripVolatileItemFields);
  const body = clean.length === 1 ? clean[0] : { voixItems: clean };
  return (
    '# Voix item snippet — paste into the timeline with Ctrl+Shift+V.\n' +
    YAML.stringify(body, { indent: 2, lineWidth: 0 })
  );
}

/**
 * Parse a pasted YAML snippet back into timeline items. Accepts a single item
 * mapping, a bare list of items, or the { voixItems: [...] } wrapper produced
 * by itemsToYamlSnippet. Unknown entries are dropped, unknown fields normalized.
 */
export function itemsFromYamlText(text: string): TimelineItem[] {
  if (!text || !text.trim()) return [];
  let parsed: unknown;
  try {
    parsed = YAML.parse(text);
  } catch {
    return [];
  }
  // Only structured input is an item snippet; scalars like "42" are not.
  if (!parsed || typeof parsed !== 'object') return [];
  if (Array.isArray(parsed)) {
    return parsed
      .filter((raw) => raw && typeof raw === 'object' && !Array.isArray(raw))
      .map((raw, i) => normalizeItem(raw, i))
      .filter(Boolean) as TimelineItem[];
  }
  const rec = asRecord(parsed);
  const wrapped = rec.voixItems ?? rec.items;
  if (Array.isArray(wrapped)) {
    return wrapped
      .filter((raw) => raw && typeof raw === 'object' && !Array.isArray(raw))
      .map((raw, i) => normalizeItem(raw, i))
      .filter(Boolean) as TimelineItem[];
  }
  const one = normalizeItem(parsed, 0);
  return one ? [one] : [];
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

const ITEM_ANIMATIONS: ItemAnimation[] = [
  'none',
  'fade',
  'slide-up',
  'slide-down',
  'slide-left',
  'slide-right',
  'zoom',
  'pop',
];

function normalizeAnimation(value: unknown): ItemAnimation | undefined {
  return typeof value === 'string' && ITEM_ANIMATIONS.includes(value as ItemAnimation)
    ? (value as ItemAnimation)
    : undefined;
}

const SHAPE_KINDS: ShapeKind[] = [
  'rectangle',
  'ellipse',
  'triangle',
  'arrow',
  'line',
  'star',
  'speech',
  'burst',
];

function normalizeShapeKind(value: unknown): ShapeKind {
  return typeof value === 'string' && SHAPE_KINDS.includes(value as ShapeKind)
    ? (value as ShapeKind)
    : 'rectangle';
}

function normalizeMarker(raw: unknown, index: number): Marker | null {
  const rec = asRecord(raw);
  if (rec.time === undefined) return null;
  const time = Number(rec.time);
  if (!Number.isFinite(time)) return null;
  return {
    id: String(rec.id ?? `marker_${index}`),
    time: Math.max(0, time),
    label: rec.label ? String(rec.label) : undefined,
    color: rec.color ? String(rec.color) : undefined,
  };
}

/** Per-line subtitle tweaks on a voice item (partial; all keys optional). */
function normalizeSubtitleOverride(raw: unknown): VoiceItem['subtitleOverride'] | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const rec = asRecord(raw);
  const num = (value: unknown, min: number, max: number) => {
    if (value === undefined || !Number.isFinite(Number(value))) return undefined;
    return Math.max(min, Math.min(max, Number(value)));
  };
  const out: NonNullable<VoiceItem['subtitleOverride']> = {};
  const fontSize = num(rec.fontSize, 16, 96);
  if (fontSize !== undefined) out.fontSize = fontSize;
  const lineHeight = num(rec.lineHeight, 0.8, 2.5);
  if (lineHeight !== undefined) out.lineHeight = lineHeight;
  const letterSpacing = num(rec.letterSpacing, -4, 20);
  if (letterSpacing !== undefined) out.letterSpacing = letterSpacing;
  const yOffsetPercent = num(rec.yOffsetPercent, 0, 40);
  if (yOffsetPercent !== undefined) out.yOffsetPercent = yOffsetPercent;
  // Both offsets are canvas percentages (50 = centred). The old -40..40
  // clamp moved explicitly centred subtitles to 40% after a YAML roundtrip.
  const xOffsetPercent = num(rec.xOffsetPercent, 0, 100);
  if (xOffsetPercent !== undefined) out.xOffsetPercent = xOffsetPercent;
  const maxWidthPercent = num(rec.maxWidthPercent, 20, 100);
  if (maxWidthPercent !== undefined) out.maxWidthPercent = maxWidthPercent;
  if (typeof rec.textColor === 'string' && rec.textColor) out.textColor = rec.textColor;
  // 字幕プリセットを行単位で切り替える用（band など）: 背景帯・ルビ・縁取りも差し替え可
  if (rec.bgStyle === 'pill' || rec.bgStyle === 'banner' || rec.bgStyle === 'none') {
    out.bgStyle = rec.bgStyle;
  }
  if (typeof rec.bgColor === 'string' && rec.bgColor) out.bgColor = rec.bgColor;
  if (rec.rubyDisplay === 'above' || rec.rubyDisplay === 'hidden' || rec.rubyDisplay === 'inline') {
    out.rubyDisplay = rec.rubyDisplay;
  }
  if (typeof rec.strokeColor === 'string' && rec.strokeColor) out.strokeColor = rec.strokeColor;
  if (rec.strokeWidth !== undefined && Number.isFinite(Number(rec.strokeWidth))) {
    out.strokeWidth = Math.max(0, Math.min(40, Number(rec.strokeWidth)));
  }
  if (typeof rec.outerStrokeColor === 'string' && rec.outerStrokeColor) {
    out.outerStrokeColor = rec.outerStrokeColor;
  }
  if (rec.outerStrokeWidth !== undefined && Number.isFinite(Number(rec.outerStrokeWidth))) {
    out.outerStrokeWidth = Math.max(0, Math.min(40, Number(rec.outerStrokeWidth)));
  }
  if (typeof rec.hasShadow === 'boolean') out.hasShadow = rec.hasShadow;
  if (typeof rec.shadowColor === 'string' && rec.shadowColor) out.shadowColor = rec.shadowColor;
  if (rec.shadowBlur !== undefined && Number.isFinite(Number(rec.shadowBlur))) {
    out.shadowBlur = Math.max(0, Math.min(60, Number(rec.shadowBlur)));
  }
  if (rec.shadowOffsetY !== undefined && Number.isFinite(Number(rec.shadowOffsetY))) {
    out.shadowOffsetY = Math.max(-30, Math.min(30, Number(rec.shadowOffsetY)));
  }
  if (
    typeof rec.fontWeight === 'string' &&
    ['600', '700', '800', '900'].includes(rec.fontWeight)
  ) {
    out.fontWeight = rec.fontWeight as SubtitleStyle['fontWeight'];
  }
  if (rec.align === 'left' || rec.align === 'center' || rec.align === 'right') {
    out.align = rec.align;
  }
  if (typeof rec.bubbleBorderColor === 'string' && rec.bubbleBorderColor) {
    out.bubbleBorderColor = rec.bubbleBorderColor;
  }
  if (typeof rec.bubbleEnabled === 'boolean') out.bubbleEnabled = rec.bubbleEnabled;
  if (rec.bubbleTail === 'left' || rec.bubbleTail === 'right' || rec.bubbleTail === 'none') {
    out.bubbleTail = rec.bubbleTail;
  }
  return Object.keys(out).length ? out : undefined;
}

function normalizeBubble(raw: unknown): SubtitleBubbleStyle | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const rec = asRecord(raw);
  const numeric = (value: unknown, fallback: number, min: number, max: number) =>
    value !== undefined && Number.isFinite(Number(value))
      ? Math.max(min, Math.min(max, Number(value)))
      : fallback;
  // Speech-bubble tail. `yPercent` is stored as a 0..1 fraction; accepting
  // 0..100 too makes hand-authored YAML forgiving (78 is treated as 0.78).
  let tail: SubtitleBubbleStyle['tail'];
  if (rec.tail && typeof rec.tail === 'object') {
    const tailRec = asRecord(rec.tail);
    const side = tailRec.side === 'left' || tailRec.side === 'right' || tailRec.side === 'none'
      ? tailRec.side
      : undefined;
    if (side) {
      const rawY = Number(tailRec.yPercent);
      const yPercent = Number.isFinite(rawY)
        ? rawY > 1
          ? Math.max(0, Math.min(1, rawY / 100))
          : Math.max(0, Math.min(1, rawY))
        : 0.8;
      tail = {
        side,
        yPercent,
        offsetX: numeric(tailRec.offsetX, 0, -200, 200),
        size: numeric(tailRec.size, 26, 6, 120),
      };
    }
  }
  return {
    enabled: Boolean(rec.enabled),
    fillColor: rec.fillColor ? String(rec.fillColor) : undefined,
    borderColor: rec.borderColor ? String(rec.borderColor) : undefined,
    borderWidth: numeric(rec.borderWidth, 4, 0, 30),
    radius: numeric(rec.radius, 30, 0, 120),
    paddingX: numeric(rec.paddingX, 36, 0, 200),
    paddingY: numeric(rec.paddingY, 18, 0, 120),
    shadow: rec.shadow !== undefined ? Boolean(rec.shadow) : true,
    tail,
  };
}

function normalizeStyle(raw: unknown, fallback: SubtitleStyle = DEFAULT_SUBTITLE_STYLE): SubtitleStyle {
  const rec = asRecord(raw);
  return {
    ...fallback,
    ...rec,
    bubble: normalizeBubble(rec.bubble) ?? fallback.bubble,
    maxWidthPercent:
      rec.maxWidthPercent !== undefined && Number.isFinite(Number(rec.maxWidthPercent))
        ? Math.max(20, Math.min(100, Number(rec.maxWidthPercent)))
        : fallback.maxWidthPercent,
    textColor: String(rec.textColor ?? fallback.textColor),
    fontSize: Number(rec.fontSize ?? fallback.fontSize) || fallback.fontSize,
    fontFamily: String(rec.fontFamily ?? fallback.fontFamily),
    fontWeight: (rec.fontWeight as SubtitleStyle['fontWeight']) || fallback.fontWeight,
    lineHeight:
      rec.lineHeight !== undefined && Number.isFinite(Number(rec.lineHeight))
        ? Math.max(0.6, Math.min(3, Number(rec.lineHeight)))
        : fallback.lineHeight,
    letterSpacing:
      rec.letterSpacing !== undefined && Number.isFinite(Number(rec.letterSpacing))
        ? Math.max(-20, Math.min(80, Number(rec.letterSpacing)))
        : fallback.letterSpacing,
    italic: rec.italic !== undefined ? Boolean(rec.italic) : fallback.italic,
    underline: rec.underline !== undefined ? Boolean(rec.underline) : fallback.underline,
    strikethrough:
      rec.strikethrough !== undefined ? Boolean(rec.strikethrough) : fallback.strikethrough,
    wordWrap: rec.wordWrap !== undefined ? Boolean(rec.wordWrap) : fallback.wordWrap,
    vertical: rec.vertical !== undefined ? Boolean(rec.vertical) : fallback.vertical,
    strokeColor: String(rec.strokeColor ?? fallback.strokeColor),
    strokeWidth: Number(rec.strokeWidth ?? fallback.strokeWidth) || 0,
    bgStyle: (rec.bgStyle as SubtitleStyle['bgStyle']) || fallback.bgStyle,
    yOffsetPercent: Number(rec.yOffsetPercent ?? fallback.yOffsetPercent),
    rubyDisplay: (rec.rubyDisplay as SubtitleStyle['rubyDisplay']) || fallback.rubyDisplay,
  };
}

function normalizeCharacter(raw: unknown, index: number): Character | null {
  const rec = asRecord(raw);
  if (!rec.id && !rec.name) return null;
  const avatar = asRecord(rec.avatar);
  return {
    id: String(rec.id ?? `char_${index + 1}`),
    name: String(rec.name ?? `Speaker ${index + 1}`),
    ttsProviderId: String(rec.ttsProviderId ?? 'voicevox'),
    speakerId: Number(rec.speakerId ?? 3),
    ttsVoice: rec.ttsVoice ? String(rec.ttsVoice) : undefined,
    styleId: rec.styleId !== undefined ? Number(rec.styleId) : undefined,
    avatar: {
      idle: String(avatar.idle ?? '/characters/zundamon.png'),
      speaking: avatar.speaking ? String(avatar.speaking) : undefined,
      blinking: avatar.blinking ? String(avatar.blinking) : undefined,
      expressions: avatar.expressions
        ? Object.fromEntries(
            Object.entries(asRecord(avatar.expressions)).map(([k, v]) => [k, String(v)])
          )
        : undefined,
      mouths: avatar.mouths
        ? Object.fromEntries(
            Object.entries(asRecord(avatar.mouths))
              .filter(([k]) => ['a', 'i', 'u', 'e', 'o'].includes(k))
              .map(([k, v]) => [k, String(v)])
          )
        : undefined,
      lipFlap: typeof avatar.lipFlap === 'boolean' ? avatar.lipFlap : undefined,
    },
    subtitleStyle: normalizeStyle(rec.subtitleStyle),
    position: (rec.position as Character['position']) || (index % 2 === 0 ? 'left' : 'right'),
    customX: rec.customX !== undefined ? Number(rec.customX) : undefined,
    customY: rec.customY !== undefined ? Number(rec.customY) : undefined,
    scale: rec.scale !== undefined ? Number(rec.scale) : undefined,
    flipH: Boolean(rec.flipH),
    flipX: Boolean(rec.flipX),
    voiceVolume: rec.voiceVolume !== undefined ? Number(rec.voiceVolume) : undefined,
    speedScale: rec.speedScale !== undefined ? Number(rec.speedScale) : undefined,
    pitchScale: rec.pitchScale !== undefined ? Number(rec.pitchScale) : undefined,
    intonationScale: rec.intonationScale !== undefined ? Number(rec.intonationScale) : undefined,
    voiceTone: rec.voiceTone ? String(rec.voiceTone) : undefined,
    zIndex: rec.zIndex !== undefined ? Number(rec.zIndex) : undefined,
    idleMotion:
      rec.idleMotion === 'bob' || rec.idleMotion === 'sway' || rec.idleMotion === 'float'
        ? rec.idleMotion
        : rec.idleMotion === 'none'
          ? 'none'
          : undefined,
    idleMotionAmount:
      rec.idleMotionAmount !== undefined && Number.isFinite(Number(rec.idleMotionAmount))
        ? Math.max(0, Math.min(30, Number(rec.idleMotionAmount)))
        : undefined,
    idleMotionSpeed:
      rec.idleMotionSpeed !== undefined && Number.isFinite(Number(rec.idleMotionSpeed))
        ? Math.max(0.05, Math.min(4, Number(rec.idleMotionSpeed)))
        : undefined,
    edgeColor: rec.edgeColor ? String(rec.edgeColor) : undefined,
    edgeWidth:
      rec.edgeWidth !== undefined && Number.isFinite(Number(rec.edgeWidth))
        ? Math.max(0, Math.min(80, Number(rec.edgeWidth)))
        : undefined,
    mouthStyle:
      rec.mouthStyle === 'still' || rec.mouthStyle === 'subtle' || rec.mouthStyle === 'vowel'
        ? rec.mouthStyle
        : undefined,
    mouthFlapHz:
      rec.mouthFlapHz !== undefined && Number.isFinite(Number(rec.mouthFlapHz))
        ? Math.max(0.2, Math.min(6, Number(rec.mouthFlapHz)))
        : undefined,
    mouthOpenSprite:
      rec.mouthOpenSprite && ['a', 'i', 'u', 'e', 'o'].includes(String(rec.mouthOpenSprite))
        ? String(rec.mouthOpenSprite)
        : undefined,
  };
}

function normalizeItem(raw: unknown, index: number): TimelineItem | null {
  const rec = asRecord(raw);
  const type = String(rec.type ?? 'voice') as TimelineItem['type'];
  const base = {
    id: String(rec.id ?? `${type}_${Date.now()}_${index}`),
    layer: Number(rec.layer ?? (type === 'voice' ? 2 : type === 'text' ? 4 : type === 'image' || type === 'shape' ? 3 : type === 'audio' ? 1 : 0)),
    startTime: Math.max(0, Number(rec.startTime ?? 0)),
    duration: Math.max(0.05, Number(rec.duration ?? 1)),
    name: String(rec.name ?? type),
    effects: normalizeItemEffects(rec.effects),
    blendMode: normalizeBlendMode(rec.blendMode),
    hidden: Boolean(rec.hidden),
    locked: Boolean(rec.locked),
    fadeIn: rec.fadeIn !== undefined ? Math.max(0, Number(rec.fadeIn)) : undefined,
    fadeOut: rec.fadeOut !== undefined ? Math.max(0, Number(rec.fadeOut)) : undefined,
    animIn: normalizeAnimation(rec.animIn),
    animOut: normalizeAnimation(rec.animOut),
    keyframes: normalizeKeyframes(rec.keyframes, index),
  };

  if (type === 'voice') {
    return {
      ...base,
      type: 'voice',
      characterId: String(rec.characterId ?? ''),
      text: String(rec.text ?? ''),
      subtitleText: rec.subtitleText ? String(rec.subtitleText) : undefined,
      subtitleCues: Array.isArray(rec.subtitleCues)
        ? rec.subtitleCues
            .map((cue) => asRecord(cue))
            .filter((cue) => cue.text && Number.isFinite(Number(cue.start)))
            .map((cue) => ({
              start: Math.max(0, Math.min(base.duration, Number(cue.start))),
              text: String(cue.text),
            }))
            .sort((a, b) => a.start - b.start)
        : undefined,
      expression: rec.expression ? String(rec.expression) : 'default',
      audioKey: rec.audioKey ? String(rec.audioKey) : undefined,
      speedScale: rec.speedScale !== undefined ? Number(rec.speedScale) : 1,
      pitchScale: rec.pitchScale !== undefined ? Number(rec.pitchScale) : 0,
      volumeScale: rec.volumeScale !== undefined ? Number(rec.volumeScale) : 1,
      intonationScale:
        rec.intonationScale !== undefined && Number.isFinite(Number(rec.intonationScale))
          ? Math.max(0, Math.min(2, Number(rec.intonationScale)))
          : 1,
      prePhonemeLength:
        rec.prePhonemeLength !== undefined && Number.isFinite(Number(rec.prePhonemeLength))
          ? Math.max(0, Number(rec.prePhonemeLength))
          : 0.1,
      postPhonemeLength:
        rec.postPhonemeLength !== undefined && Number.isFinite(Number(rec.postPhonemeLength))
          ? Math.max(0, Number(rec.postPhonemeLength))
          : 0.2,
      pauseLengthScale:
        rec.pauseLengthScale !== undefined && Number.isFinite(Number(rec.pauseLengthScale))
          ? Math.max(0.1, Math.min(3, Number(rec.pauseLengthScale)))
          : 1,
      phonemes: Array.isArray(rec.phonemes)
        ? (rec.phonemes as VoiceItem['phonemes'])
        : undefined,
      expressionTimeline: normalizeExpressionTimeline(rec.expressionTimeline),
      terminal: rec.terminal ? (rec.terminal as VoiceItem['terminal']) : undefined,
      se: rec.se ? String(rec.se) : undefined,
      anim: rec.anim ? String(rec.anim) : undefined,
      flipH: typeof rec.flipH === 'boolean' ? rec.flipH : undefined,
      scale: rec.scale !== undefined ? Number(rec.scale) : undefined,
      subtitleOverride: normalizeSubtitleOverride(rec.subtitleOverride),
    };
  }

  if (type === 'audio') {
    return {
      ...base,
      type: 'audio',
      src: String(rec.src ?? ''),
      volume: Number(rec.volume ?? 1),
      speed:
        rec.speed !== undefined && Number.isFinite(Number(rec.speed))
          ? Math.max(0.25, Math.min(4, Number(rec.speed)))
          : 1,
      offset: rec.offset !== undefined ? Math.max(0, Number(rec.offset)) : 0,
      isBgm: Boolean(rec.isBgm),
      loop: Boolean(rec.loop),
      fadeIn: rec.fadeIn !== undefined ? Number(rec.fadeIn) : undefined,
      fadeOut: rec.fadeOut !== undefined ? Number(rec.fadeOut) : undefined,
      audioKey: rec.audioKey ? String(rec.audioKey) : undefined,
    };
  }

  if (type === 'text') {
    return {
      ...base,
      type: 'text',
      text: String(rec.text ?? ''),
      style: normalizeStyle(rec.style),
      xPercent: rec.xPercent !== undefined ? Number(rec.xPercent) : 50,
      yPercent: rec.yPercent !== undefined ? Number(rec.yPercent) : 50,
      widthPercent: rec.widthPercent !== undefined ? Number(rec.widthPercent) : 80,
      align: (rec.align as TextItem['align']) || 'center',
      rotation: rec.rotation !== undefined ? Number(rec.rotation) : 0,
      opacity: rec.opacity !== undefined ? Number(rec.opacity) : 1,
      displayInterval:
        rec.displayInterval !== undefined && Number.isFinite(Number(rec.displayInterval))
          ? Math.max(0, Math.min(10, Number(rec.displayInterval)))
          : undefined,
      displayDirection:
        rec.displayDirection === 'from-last'
          ? 'from-last'
          : rec.displayDirection === 'from-first'
            ? 'from-first'
            : undefined,
      hideInterval:
        rec.hideInterval !== undefined && Number.isFinite(Number(rec.hideInterval))
          ? Math.max(0, Math.min(10, Number(rec.hideInterval)))
          : undefined,
      hideDirection:
        rec.hideDirection === 'from-last'
          ? 'from-last'
          : rec.hideDirection === 'from-first'
            ? 'from-first'
            : undefined,
      charAnimation:
        rec.charAnimation === 'wave' ||
        rec.charAnimation === 'pop' ||
        rec.charAnimation === 'bounce' ||
        rec.charAnimation === 'float'
          ? (rec.charAnimation as TextCharAnimation)
          : rec.charAnimation === 'none'
            ? 'none'
            : undefined,
      charAnimationAmplitude:
        rec.charAnimationAmplitude !== undefined &&
        Number.isFinite(Number(rec.charAnimationAmplitude))
          ? Math.max(0, Math.min(40, Number(rec.charAnimationAmplitude)))
          : undefined,
      charAnimationSpeed:
        rec.charAnimationSpeed !== undefined &&
        Number.isFinite(Number(rec.charAnimationSpeed))
          ? Math.max(0.05, Math.min(6, Number(rec.charAnimationSpeed)))
          : undefined,
      charAnimationDelay:
        rec.charAnimationDelay !== undefined &&
        Number.isFinite(Number(rec.charAnimationDelay))
          ? Math.max(0, Math.min(1, Number(rec.charAnimationDelay)))
          : undefined,
    };
  }

  if (type === 'image') {
    return {
      ...base,
      type: 'image',
      src: String(rec.src ?? ''),
      x: Number(rec.x ?? 0),
      y: Number(rec.y ?? 0),
      width: Number(rec.width ?? 400),
      height: Number(rec.height ?? 400),
      opacity: rec.opacity !== undefined ? Number(rec.opacity) : 1,
      rotation: rec.rotation !== undefined ? Number(rec.rotation) : 0,
      flipH: Boolean(rec.flipH),
    };
  }

  if (type === 'shape') {
    return {
      ...base,
      type: 'shape',
      shape: normalizeShapeKind(rec.shape),
      x: Number(rec.x ?? 0),
      y: Number(rec.y ?? 0),
      width: Math.max(4, Number(rec.width ?? 400)),
      height: Math.max(4, Number(rec.height ?? 240)),
      fillColor: rec.fillColor !== undefined ? String(rec.fillColor) : '#3b82f6',
      strokeColor: rec.strokeColor !== undefined ? String(rec.strokeColor) : undefined,
      strokeWidth:
        rec.strokeWidth !== undefined ? Math.max(0, Number(rec.strokeWidth)) : 0,
      cornerRadius:
        rec.cornerRadius !== undefined ? Math.max(0, Number(rec.cornerRadius)) : 0,
      opacity:
        rec.opacity !== undefined ? Math.max(0, Math.min(1, Number(rec.opacity))) : 1,
      rotation: rec.rotation !== undefined ? Number(rec.rotation) : 0,
    };
  }

  if (type === 'video') {
    return {
      ...base,
      type: 'video',
      src: String(rec.src ?? ''),
      volume: Number(rec.volume ?? 0),
      offsetTime: Number(rec.offsetTime ?? 0),
      // PiP placement fields (script compiler emits these). fadeIn/fadeOut/
      // animIn/effects/blendMode/rotation are already normalized in `base`.
      ...(rec.speed !== undefined ? { speed: Math.max(0.25, Math.min(4, Number(rec.speed))) } : {}),
      ...(rec.fit !== undefined ? { fit: String(rec.fit) as 'cover' | 'contain' | 'stretch' } : {}),
      ...(rec.x !== undefined ? { x: Number(rec.x) } : {}),
      ...(rec.y !== undefined ? { y: Number(rec.y) } : {}),
      ...(rec.width !== undefined ? { width: Math.max(1, Number(rec.width)) } : {}),
      ...(rec.height !== undefined ? { height: Math.max(1, Number(rec.height)) } : {}),
      ...(rec.opacity !== undefined ? { opacity: Math.max(0, Math.min(1, Number(rec.opacity))) } : {}),
      ...(rec.rotation !== undefined ? { rotation: Number(rec.rotation) } : {}),
    };
  }

  return null;
}

export function normalizeProject(raw: unknown, fallbackName = 'Untitled Project'): VoixProject {
  const root = asRecord(raw);
  // Legacy JSON saved by earlier versions used `formatVersion` and an `items` array.
  const timeline = asRecord(root.timeline);
  const project: VoixProject = {
    formatVersion: '1.1.0',
    name: String(root.name ?? fallbackName),
    timeline: {
      duration: Number(timeline.duration ?? 15),
      fps: (Number(timeline.fps) === 60 ? 60 : 30) as 30 | 60,
      width: Number(timeline.width ?? 1920),
      height: Number(timeline.height ?? 1080),
      backgroundColor: String(timeline.backgroundColor ?? '#0f0f11'),
      overlayFps: Number(timeline.overlayFps ?? 15),
      videoPath: timeline.videoPath ? String(timeline.videoPath) : undefined,
      videoVolume: timeline.videoVolume !== undefined ? Number(timeline.videoVolume) : 1,
      videoSpeed:
        timeline.videoSpeed !== undefined && Number.isFinite(Number(timeline.videoSpeed))
          ? Math.max(0.25, Math.min(4, Number(timeline.videoSpeed)))
          : 1,
      videoOffset:
        timeline.videoOffset !== undefined && Number.isFinite(Number(timeline.videoOffset))
          ? Math.max(0, Number(timeline.videoOffset))
          : 0,
      videoFit:
        timeline.videoFit === 'cover'
          ? 'cover'
          : timeline.videoFit === 'stretch'
            ? 'stretch'
            : 'contain',
      videoMotion: normalizeBackgroundMotion(timeline.videoMotion),
      videoMotionAmount: normalizeBackgroundMotionAmount(timeline.videoMotionAmount),
      ducking: normalizeDucking(timeline.ducking),
      loudness: normalizeLoudness(timeline.loudness),
    },
    characters: Array.isArray(root.characters)
      ? (root.characters
          .map((c, i) => normalizeCharacter(c, i))
          .filter(Boolean) as Character[])
      : [],
    items: Array.isArray(root.items)
      ? (root.items.map((it, i) => normalizeItem(it, i)).filter(Boolean) as TimelineItem[])
      : [],
    markers: Array.isArray(root.markers)
      ? (root.markers
          .map((marker, i) => normalizeMarker(marker, i))
          .filter(Boolean) as Marker[])
          .sort((a, b) => a.time - b.time)
      : [],
    tracks: DEFAULT_TRACKS.map((track) => {
      const found = Array.isArray(root.tracks)
        ? (root.tracks as unknown[])
            .map(asRecord)
            .find((t) => String(t.id) === track.id)
        : undefined;
      return found
        ? {
            ...track,
            name: String(found.name ?? track.name),
            visible: found.visible !== false,
            locked: Boolean(found.locked),
            muted: Boolean(found.muted),
          }
        : { ...track };
    }),
    notes: root.notes ? String(root.notes) : undefined,
  };
  return project;
}

export function projectFromYaml(text: string): VoixProject {
  const trimmed = text.trim();
  if (!trimmed) throw new Error('Empty project file');
  let parsed: unknown;
  try {
    parsed = YAML.parse(trimmed);
  } catch (yamlError) {
    // Legacy `.voix` / `.json` files are plain JSON.
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      throw new Error(`Invalid YAML: ${String(yamlError)}`);
    }
  }
  const rec = asRecord(parsed);
  if (!rec.items && !rec.characters && !rec.timeline) {
    throw new Error('This file does not look like a Voix project');
  }
  return normalizeProject(parsed);
}

export const SAMPLE_PROJECT_YAML = `# Voix sample project
format: voix-project
version: 1.1.0
name: YAML Demo
timeline:
  width: 1920
  height: 1080
  fps: 30
  duration: 12
  backgroundColor: '#101114'
  overlayFps: 15
characters:
  - id: zundamon
    name: ずんだもん
    ttsProviderId: voicevox
    speakerId: 3
    position: left
    avatar:
      idle: /characters/zundamon.png
      speaking: /characters/zundamon_talking.png
      blinking: /characters/zundamon_blinking.png
items:
  - id: demo_1
    type: voice
    characterId: zundamon
    text: YAMLで台本を管理するのは快適なのだ！
    expression: smile
    startTime: 0.5
    duration: 2.4
    anim: bounce
    se: pop
  - id: demo_2
    type: text
    text: 'YAML → タイムライン ↔ 動画'
    startTime: 4
    duration: 3
    xPercent: 50
    yPercent: 20
    style:
      fontSize: 64
      textColor: '#ffffff'
      strokeColor: '#0a0a0c'
      strokeWidth: 6
      bgStyle: none
      yOffsetPercent: 12
  - id: demo_bgm
    type: audio
    src: /path/to/bgm.mp3
    volume: 0.3
    isBgm: true
    loop: true
    startTime: 0
    duration: 12
`;
