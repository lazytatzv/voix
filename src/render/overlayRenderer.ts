import { BackgroundMotion, Character, ImageItem, ShapeItem, SubtitleStyle, TextItem, TimelineItem, TrackState, VideoItem, VoiceItem } from '../types';
import { getCachedImage, getImageContentBounds } from './imageCache';
import { computeItemMotion } from './itemMotion';
import { subtitleTextAtTime } from '../utils/subtitleCues';
import { resolveItemTransform, sampleKeyframes } from './keyframes';
import { buildCanvasFilter } from './itemEffects';
import { canvasBlendMode } from './blendModes';
import { getSubtitleDisplayText, parsePronunciationTokens, PronunciationToken } from '../utils/pronunciation';
import { computeTextRevealRange, textRevealCharacterCount } from '../utils/textReveal';
import type { TextRevealTiming } from '../utils/textReveal';
import { isTrackVisible } from '../utils/tracks';
import { resolveExpressionAt } from '../utils/expressionTimeline';
import { resolveBackgroundMotion } from '../utils/backgroundMotion';
import { planVisualLayers, VisualLayerItem } from './visualLayers';
import { charAnimationState, characterIdleState, characterPhaseSeed } from './charAnimation';
import type { TextCharAnimation } from '../types';

export interface OverlayRenderOptions {
  width: number;
  height: number;
  time: number;
  characters: Character[];
  items: TimelineItem[];
  tracks?: TrackState[];
  /** Enables lip flap / hop animation. Preview passes its play state, export passes true. */
  isPlaying?: boolean;
  showCharacters?: boolean;
  showTerminal?: boolean;
  /** Draw a subtle safe-area boundary (preview only). */
  showSafeArea?: boolean;
  /** Optional background video element for live preview composition. */
  backgroundVideo?: HTMLVideoElement | null;
  /** How the background video fills the frame. Defaults to contain. */
  backgroundFit?: 'contain' | 'cover' | 'stretch';
  /** Ken Burns style camera move for the background video. */
  backgroundMotion?: BackgroundMotion;
  /** Strength of the background camera move (0.02 - 0.5). */
  backgroundMotionAmount?: number;
  /** Project duration used to pace the background camera move. */
  duration?: number;
  /**
   * Synchronous frame loader for PiP video items that were frame-expanded by
   * the headless renderer (item.framesDir set). The loader decodes frame
   * `index` (0-based) of the item's extracted sequence and returns it, or
   * null on failure. Live preview does not set this — video items are
   * composited by the desktop shell there.
   */
  videoFrameLoader?: (item: VideoItem, index: number) => unknown | null;
}

const FALLBACK_STYLE: SubtitleStyle = {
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
  // 字幕は「PID(ピーアイディー)」→「PID」のように読み注記を非表示にするのが既定。
  // furigana を付けたいプロジェクトだけ明示的に 'above' を指定する。
  rubyDisplay: 'hidden',
};

function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number | number[]
) {
  if (typeof ctx.roundRect === 'function') {
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, r as number);
    return;
  }
  const radius = Array.isArray(r) ? Math.max(...r) : r;
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function fontPrefix(style: SubtitleStyle): string {
  return `${style.italic ? 'italic ' : ''}${style.fontWeight || '900'}`;
}

function activeVoiceAt(items: TimelineItem[], time: number): VoiceItem | undefined {
  return items
    .filter(
      (item): item is VoiceItem =>
        item.type === 'voice' &&
        !item.hidden &&
        time >= item.startTime &&
        time < item.startTime + item.duration
    )
    .sort((a, b) => b.startTime - a.startTime)[0];
}

function wrapText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  letterSpacing = 0
): string[] {
  const measure = (value: string) =>
    ctx.measureText(value).width + letterSpacing * Math.max(0, value.length - 1);
  const explicit = text.split('\n');
  const lines: string[] = [];
  for (const paragraph of explicit) {
    if (measure(paragraph) <= maxWidth) {
      lines.push(paragraph);
      continue;
    }
    let current = '';
    let parenDepth = 0;
    for (const char of paragraph) {
      if (char === '(' || char === '（' || char === '[' || char === '［') parenDepth++;
      if (char === ')' || char === '）' || char === ']' || char === '］') parenDepth = Math.max(0, parenDepth - 1);
      const next = current + char;
      if (measure(next) > maxWidth && current.length > 0 && parenDepth === 0) {
        // Prefer breaking after Japanese punctuation / spaces.
        const breakMatch = current.match(/^([\s\S]*[、。！？!?，,])/);
        if (breakMatch && breakMatch[1].length >= current.length * 0.55) {
          lines.push(breakMatch[1].trimEnd());
          current = current.slice(breakMatch[1].length) + char;
        } else {
          lines.push(current);
          current = char;
        }
      } else {
        current = next;
      }
    }
    if (current) lines.push(current);
  }
  return lines.length > 0 ? lines : [''];
}

interface StyledTextOptions {
  text: string;
  style: SubtitleStyle;
  centerX: number;
  centerY: number;
  maxWidth: number;
  align?: 'left' | 'center' | 'right';
  opacity?: number;
  rotation?: number;
  /** Pixel offset from the configured center, used by enter/exit motion. */
  offsetX?: number;
  offsetY?: number;
  /** Uniform scale around the text center. */
  scale?: number;
  /** Default line height multiplier. */
  lineHeight?: number;
  /** Per-character reveal/hide animation (YMM4 character display). */
  reveal?: TextRevealTiming;
  /** Scaling factor relative to 1080p reference height. */
  resolutionScale?: number;
  /** Canvas height in px. When set, the text block / bubble is clamped so it
   * never rests outside the frame (overflow is a bug, not a style). */
  canvasHeight?: number;
  /** Cute per-character motion for hand-lettered headings. */
  charAnimation?: {
    type: TextCharAnimation;
    elapsed: number;
    amplitude?: number;
    speed?: number;
    delay?: number;
  };
}

/**
 * Japanese vertical writing: each newline starts a new column, characters run
 * top to bottom, and ruby annotations are stacked to the right of the base
 * characters. Kept separate from the horizontal path so line breaking and
 * background plates can follow different geometry.
 */
function drawVerticalStyledText(
  ctx: CanvasRenderingContext2D,
  options: StyledTextOptions,
  style: SubtitleStyle
) {
  const rubyMode = style.rubyDisplay || 'hidden';
  let displayText = options.text || '';
  if (rubyMode === 'hidden') displayText = getSubtitleDisplayText(displayText);
  const centerX = options.centerX + (options.offsetX ?? 0);
  const centerY = options.centerY + (options.offsetY ?? 0);
  const revealRange = options.reveal
    ? computeTextRevealRange(textRevealCharacterCount(displayText), options.reveal)
    : null;
  const isRevealed = (index: number) =>
    !revealRange || (index >= revealRange.start && index < revealRange.end);
  const fontSize = style.fontSize || 48;
  const font = `${fontPrefix(style)} ${fontSize}px ${style.fontFamily || FALLBACK_STYLE.fontFamily}`;
  const columnGap = fontSize * (style.lineHeight ?? 1.32);
  const charAdvance = Math.max(fontSize * 0.5, fontSize + (style.letterSpacing ?? 0));
  const align = options.align || style.align || 'center';
  const columns = displayText.split('\n');
  const columnCount = Math.max(1, columns.length);
  const maxRows = Math.max(
    1,
    ...columns.map((line) => Array.from(getSubtitleDisplayText(line)).length)
  );
  const blockHeight = maxRows * charAdvance;
  const blockTop = centerY - blockHeight / 2 + charAdvance / 2;

  let firstX = centerX - ((columnCount - 1) * columnGap) / 2;
  if (align === 'left') {
    firstX = centerX - options.maxWidth / 2 + columnGap / 2;
  } else if (align === 'right') {
    firstX = centerX + options.maxWidth / 2 - ((columnCount - 1) * columnGap) - columnGap / 2;
  }

  interface Glyph {
    char: string;
    row: number;
    x: number;
    /** Global character index used by reveal/hide animation. */
    index: number;
    reading?: string;
    /** Inline highlight color from [色]...[/色] / **...** markup. */
    highlightColor?: string;
  }

  const glyphs: Glyph[] = [];
  columns.forEach((line, columnIndex) => {
    const columnX = firstX + columnIndex * columnGap;
    // Always tokenize so inline highlight colors survive even with ruby hidden.
    const tokens = parsePronunciationTokens(line);
    let row = 0;
    tokens.forEach((token) => {
      Array.from(token.text).forEach((char, charIndex) => {
        glyphs.push({
          char,
          row,
          x: columnX,
          index: glyphs.length,
          reading: charIndex === 0 ? token.reading : undefined,
          highlightColor: token.highlightColor,
        });
        row += 1;
      });
    });
  });

  ctx.save();
  ctx.globalAlpha = options.opacity ?? 1;
  ctx.font = font;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  ctx.miterLimit = 2;

  const scale = options.scale ?? 1;
  if (options.rotation || scale !== 1) {
    ctx.translate(centerX, centerY);
    if (options.rotation) ctx.rotate((options.rotation * Math.PI) / 180);
    if (scale !== 1) ctx.scale(scale, scale);
    ctx.translate(-centerX, -centerY);
  }

  if (style.bgStyle === 'pill' || style.bgStyle === 'banner') {
    const plateWidth = fontSize + 26;
    const columnRows = new Map<number, number>();
    glyphs.forEach((glyph) => {
      const columnIndex = Math.round((glyph.x - firstX) / columnGap);
      columnRows.set(columnIndex, Math.max(columnRows.get(columnIndex) ?? 0, glyph.row + 1));
    });
    ctx.fillStyle = style.bgColor || 'rgba(12, 13, 17, 0.82)';
    columnRows.forEach((rows, columnIndex) => {
      const x = firstX + columnIndex * columnGap;
      const height = rows * charAdvance + 26;
      roundRectPath(
        ctx,
        x - plateWidth / 2,
        blockTop - charAdvance / 2 - 13,
        plateWidth,
        height,
        style.bgStyle === 'banner' ? 2 : 14
      );
      ctx.fill();
    });
  }

  const applyShadow = () => {
    if (!style.hasShadow) return;
    ctx.shadowColor = style.shadowColor || 'rgba(0,0,0,0.85)';
    ctx.shadowBlur = style.shadowBlur ?? 8;
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = style.shadowOffsetY ?? 4;
  };
  const clearShadow = () => {
    ctx.shadowColor = 'transparent';
    ctx.shadowBlur = 0;
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = 0;
  };

  const paintLayer = (mode: 'outerStroke' | 'innerStroke' | 'fill') => {
    ctx.font = font;
    ctx.textAlign = 'center';
    glyphs.forEach((glyph) => {
      if (!isRevealed(glyph.index)) return;
      const y = blockTop + glyph.row * charAdvance;
      if (mode === 'outerStroke') {
        ctx.lineWidth = style.outerStrokeWidth || 0;
        ctx.strokeStyle = style.outerStrokeColor || 'transparent';
        if (ctx.lineWidth > 0) ctx.strokeText(glyph.char, glyph.x, y);
      } else if (mode === 'innerStroke') {
        ctx.lineWidth = style.strokeWidth || 0;
        ctx.strokeStyle = style.strokeColor || 'transparent';
        if (ctx.lineWidth > 0) ctx.strokeText(glyph.char, glyph.x, y);
      } else {
        ctx.fillStyle = glyph.highlightColor || style.textColor || '#ffffff';
        ctx.fillText(glyph.char, glyph.x, y);
        if (style.underline || style.strikethrough) {
          const thickness = Math.max(1, fontSize * 0.055);
          if (style.underline) {
            ctx.fillRect(
              glyph.x + fontSize * 0.46,
              y - charAdvance / 2,
              thickness,
              charAdvance
            );
          }
          if (style.strikethrough) {
            ctx.fillRect(glyph.x - thickness / 2, y - charAdvance / 2, thickness, charAdvance);
          }
        }
      }
    });
  };

  if ((style.outerStrokeWidth || 0) > 0) {
    applyShadow();
    paintLayer('outerStroke');
    clearShadow();
  }
  if ((style.strokeWidth || 0) > 0) paintLayer('innerStroke');
  if ((style.outerStrokeWidth || 0) <= 0) {
    applyShadow();
    paintLayer('fill');
    clearShadow();
  } else {
    paintLayer('fill');
  }

  if (rubyMode === 'above') {
    const rubySize = Math.max(12, Math.round(fontSize * 0.36));
    const rubyAdvance = rubySize * 1.05;
    ctx.font = `${fontPrefix({ ...style, fontWeight: '700' })} ${rubySize}px ${style.fontFamily || FALLBACK_STYLE.fontFamily}`;
    ctx.fillStyle = style.textColor || '#ffffff';
    ctx.textAlign = 'center';
    glyphs.forEach((glyph) => {
      if (!glyph.reading || !isRevealed(glyph.index)) return;
      const y = blockTop + glyph.row * charAdvance;
      const chars = Array.from(glyph.reading);
      const startY = y - ((chars.length - 1) * rubyAdvance) / 2;
      chars.forEach((char, index) => {
        ctx.fillText(char, glyph.x + fontSize * 0.64, startY + index * rubyAdvance);
      });
    });
  }

  ctx.restore();
}

function drawStyledText(ctx: CanvasRenderingContext2D, options: StyledTextOptions) {
  const resScale = options.resolutionScale ?? 1;
  const rawStyle = { ...FALLBACK_STYLE, ...options.style };
  const style: SubtitleStyle = {
    ...rawStyle,
    fontSize: Math.round((rawStyle.fontSize || 60) * resScale),
    // Zero is an intentional style value (e.g. white text with only a thin
    // speaker-coloured outer rim). `||` used to restore a 10px inner stroke,
    // which completely covered that rim.
    strokeWidth: Math.round((rawStyle.strokeWidth ?? 10) * resScale),
    outerStrokeWidth: Math.round((rawStyle.outerStrokeWidth ?? 18) * resScale),
    shadowBlur: Math.round((rawStyle.shadowBlur ?? 14) * resScale),
    shadowOffsetY: Math.round((rawStyle.shadowOffsetY ?? 6) * resScale),
    letterSpacing: Math.round((rawStyle.letterSpacing ?? 2) * resScale),
  };
  if (style.vertical) {
    drawVerticalStyledText(ctx, options, style);
    return;
  }
  const align = options.align || style.align || 'center';
  const rubyMode = style.rubyDisplay || 'hidden';
  let displayText = options.text || '';
  if (rubyMode === 'hidden') displayText = getSubtitleDisplayText(displayText);
  const centerX = options.centerX + (options.offsetX ?? 0);
  let centerY = options.centerY + (options.offsetY ?? 0);

  const font = `${fontPrefix(style)} ${style.fontSize || 60}px ${style.fontFamily || FALLBACK_STYLE.fontFamily}`;
  ctx.save();
  ctx.globalAlpha = options.opacity ?? 1;
  ctx.font = font;
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  ctx.miterLimit = 2;

  const lines =
    style.wordWrap === false
      ? displayText.split('\n')
      : wrapText(
          ctx,
          displayText,
          Math.max(40, options.maxWidth),
          style.letterSpacing ?? 0
        );
  const lineHeight =
    (style.fontSize || 48) *
    (style.lineHeight ?? options.lineHeight ?? 1.32);
  const totalHeight = (lines.length - 1) * lineHeight;

  // ---- Keep the group inside the canvas at rest ----
  // Only the motion-free (static) center is clamped; enter/exit motion offsets
  // are added on top, so slide-in animations still start outside the frame and
  // settle inside it.
  let effectiveCenterY = centerY;
  if (options.canvasHeight && options.canvasHeight > 0) {
    const rs0 = options.resolutionScale ?? 1;
    const bubblePadY = (style.bubble?.paddingY ?? 18) * rs0;
    const halfH =
      totalHeight / 2 +
      (style.fontSize || 48) / 2 +
      (style.bubble?.enabled ? bubblePadY : 0);
    const edgeMargin = 12 * rs0;
    const topLimit = edgeMargin + halfH;
    const bottomLimit = Math.max(
      topLimit,
      options.canvasHeight - edgeMargin - halfH
    );
    const clampedStaticY = Math.min(
      Math.max(options.centerY, topLimit),
      bottomLimit
    );
    effectiveCenterY = clampedStaticY + (options.offsetY ?? 0);
  }
  centerY = effectiveCenterY;

  const blockTop = centerY - totalHeight / 2;

  // Always tokenize (even with ruby hidden) so inline highlight colors apply.
  const lineTokens: PronunciationToken[][] = lines.map((lineText) =>
    parsePronunciationTokens(lineText)
  );
  const totalRevealChars = lineTokens.reduce(
    (sum, tokens) =>
      sum + tokens.reduce((lineSum, token) => lineSum + Array.from(token.text).length, 0),
    0
  );
  const revealRange = options.reveal
    ? computeTextRevealRange(totalRevealChars, options.reveal)
    : null;
  let globalCharIndex = 0;

  const scale = options.scale ?? 1;
  if (options.rotation || scale !== 1) {
    ctx.translate(centerX, centerY);
    if (options.rotation) ctx.rotate((options.rotation * Math.PI) / 180);
    if (scale !== 1) ctx.scale(scale, scale);
    ctx.translate(-centerX, -centerY);
  }

  // Rounded subtitle bubble. Drawn after the item transform so it scales and
  // rotates with the text during enter animations.
  const bubble = style.bubble;
  if (bubble?.enabled) {
    const rs = options.resolutionScale ?? 1;
    const padX = (bubble.paddingX ?? 36) * rs;
    const padY = (bubble.paddingY ?? 18) * rs;
    ctx.font = font;
    let maxLineWidth = 0;
    for (const line of lines) {
      maxLineWidth = Math.max(
        maxLineWidth,
        ctx.measureText(getSubtitleDisplayText(line)).width
      );
    }
    const bubbleW = Math.min(options.maxWidth, maxLineWidth + padX * 2);
    const bubbleH = totalHeight + (style.fontSize || 48) + padY * 2;
    const bubbleX =
      align === 'center'
        ? centerX - bubbleW / 2
        : align === 'left'
          ? centerX - options.maxWidth / 2
          : centerX + options.maxWidth / 2 - bubbleW;
    const bubbleY = centerY - bubbleH / 2;
    const radius = Math.min((bubble.radius ?? 30) * rs, bubbleH / 2);
    ctx.save();
    if (bubble.shadow !== false) {
      ctx.shadowColor = 'rgba(30, 60, 100, 0.20)';
      ctx.shadowBlur = 20 * rs;
      ctx.shadowOffsetX = 0;
      ctx.shadowOffsetY = 7 * rs;
    }
    ctx.fillStyle = bubble.fillColor || '#fffdf8';
    roundRectPath(ctx, bubbleX, bubbleY, bubbleW, bubbleH, radius);
    ctx.fill();
    ctx.restore();
    const borderWidth = (bubble.borderWidth ?? 4) * rs;
    if (borderWidth > 0) {
      ctx.save();
      ctx.lineWidth = borderWidth;
      ctx.strokeStyle = bubble.borderColor || '#7cc7ff';
      roundRectPath(ctx, bubbleX, bubbleY, bubbleW, bubbleH, radius);
      ctx.stroke();
      ctx.restore();
    }
    // Speech-bubble tail (triangle pointing at the speaker, drawn with the
    // same fill + border so it merges with the bubble body).
    const tail = bubble.tail;
    if (tail && tail.side && tail.side !== 'none') {
      const tailSize = (tail.size ?? 26) * rs;
      const tailY = bubbleY + bubbleH * (tail.yPercent ?? 0.78);
      const tailOff = (tail.offsetX ?? 0) * rs;
      let tipX: number, baseX: number;
      if (tail.side === 'left') {
        baseX = bubbleX - borderWidth / 2;
        tipX = bubbleX - tailSize + tailOff;
      } else {
        baseX = bubbleX + bubbleW + borderWidth / 2;
        tipX = bubbleX + bubbleW + tailSize + tailOff;
      }
      const halfW = tailSize * 0.42;
      ctx.save();
      if (bubble.shadow !== false) {
        ctx.shadowColor = 'rgba(30, 60, 100, 0.20)';
        ctx.shadowBlur = 20 * rs;
        ctx.shadowOffsetY = 7 * rs;
      }
      ctx.fillStyle = bubble.fillColor || '#fffdf8';
      ctx.beginPath();
      ctx.moveTo(baseX, tailY - halfW);
      ctx.lineTo(tipX, tailY + tailSize * 0.28);
      ctx.lineTo(baseX, tailY + halfW);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
      if (borderWidth > 0) {
        ctx.save();
        ctx.lineWidth = borderWidth;
        ctx.strokeStyle = bubble.borderColor || '#7cc7ff';
        ctx.beginPath();
        ctx.moveTo(baseX, tailY - halfW);
        ctx.lineTo(tipX, tailY + tailSize * 0.28);
        ctx.lineTo(baseX, tailY + halfW);
        ctx.stroke();
        ctx.restore();
      }
    }
  }

  const charAnim = options.charAnimation;
  const animateChars = Boolean(charAnim && charAnim.type !== 'none');

  // Background band: a single plate behind the whole text block. The old
  // per-line pills overlapped each other on 2-line subtitles (lineHeight is
  // smaller than pill height), which read as a doubled, messy band.
  const bgPaddingX = 26;
  const bgPaddingY = 13;
  if (style.bgStyle === 'pill' || style.bgStyle === 'banner') {
    ctx.font = font;
    const letterSpacing = style.letterSpacing ?? 0;
    const fontPx = style.fontSize || 48;
    let bandW = options.maxWidth + bgPaddingX * 2;
    if (style.bgStyle === 'pill') {
      bandW = 0;
      lineTokens.forEach((tokens) => {
        const w =
          tokens.reduce((sum, t) => sum + ctx.measureText(t.text).width, 0) +
          letterSpacing * Math.max(0, tokens.length - 1);
        bandW = Math.max(bandW, w);
      });
      bandW += bgPaddingX * 2;
    }
    const hasRubyAny = lineTokens.some((tokens) => tokens.some((t) => Boolean(t.reading)));
    const rubyExtra = hasRubyAny ? fontPx * 0.32 : 0;
    const bandH = lineHeight * (lines.length - 1) + fontPx + bgPaddingY * 2 + rubyExtra;
    const bandX =
      style.bgStyle === 'banner' || align === 'center'
        ? centerX - bandW / 2
        : align === 'left'
        ? centerX - options.maxWidth / 2 - bgPaddingX
        : centerX + options.maxWidth / 2 + bgPaddingX - bandW;
    const bandY = blockTop - fontPx / 2 - bgPaddingY - rubyExtra / 2;
    ctx.save();
    ctx.fillStyle = style.bgColor || 'rgba(12, 13, 17, 0.82)';
    roundRectPath(ctx, bandX, bandY, bandW, bandH, style.bgStyle === 'banner' ? 2 : 14);
    ctx.fill();
    ctx.restore();
  }

  lines.forEach((_lineText, lineIndex) => {
    const lineY = blockTop + lineIndex * lineHeight;
    const tokens: PronunciationToken[] = lineTokens[lineIndex];
    const lineStartIndex = globalCharIndex;
    globalCharIndex += tokens.reduce(
      (sum, token) => sum + Array.from(token.text).length,
      0
    );
    ctx.font = font;
    const tokenWidths = tokens.map((t) => ctx.measureText(t.text).width);
    const letterSpacing = style.letterSpacing ?? 0;
    const lineWidth =
      tokenWidths.reduce((sum, w) => sum + w, 0) +
      letterSpacing * Math.max(0, tokens.length - 1);
    const leftX =
      align === 'center'
        ? centerX - lineWidth / 2
        : align === 'left'
        ? centerX - options.maxWidth / 2
        : centerX + options.maxWidth / 2 - lineWidth;

    const applyShadow = () => {
      if (!style.hasShadow) return;
      ctx.shadowColor = style.shadowColor || 'rgba(0,0,0,0.85)';
      ctx.shadowBlur = style.shadowBlur ?? 8;
      ctx.shadowOffsetX = 0;
      ctx.shadowOffsetY = style.shadowOffsetY ?? 4;
    };
    const clearShadow = () => {
      ctx.shadowColor = 'transparent';
      ctx.shadowBlur = 0;
      ctx.shadowOffsetX = 0;
      ctx.shadowOffsetY = 0;
    };

    const rubyFont = `${fontPrefix({ ...style, fontWeight: '700' })} ${Math.max(12, Math.round((style.fontSize || 48) * 0.36))}px ${style.fontFamily || FALLBACK_STYLE.fontFamily}`;
    const rubyY = lineY - (style.fontSize || 48) * 0.68;

    const drawLayer = (mode: 'outerStroke' | 'innerStroke' | 'fill') => {
      let cursor = leftX;
      let tokenStart = lineStartIndex;
      ctx.textAlign = 'left';
      tokens.forEach((token, i) => {
        const tokenChars = Array.from(token.text);
        const tokenLength = tokenChars.length;
        const tokenWidth = tokenWidths[i];
        let drawText = token.text;
        let prefixWidth = 0;

        if (revealRange) {
          const visibleStart = Math.max(tokenStart, revealRange.start);
          const visibleEnd = Math.min(tokenStart + tokenLength, revealRange.end);
          if (visibleEnd <= visibleStart) {
            drawText = '';
          } else {
            const startOffset = visibleStart - tokenStart;
            const endOffset = visibleEnd - tokenStart;
            drawText = tokenChars.slice(startOffset, endOffset).join('');
            // Keep later characters at their final positions while the first
            // characters of a token are hidden by the from-first hide phase.
            if (startOffset > 0) {
              prefixWidth = ctx.measureText(
                tokenChars.slice(0, startOffset).join('')
              ).width;
            }
          }
        }

        const tokenFullyVisible =
          !revealRange ||
          (tokenStart >= revealRange.start &&
            tokenStart + tokenLength <= revealRange.end);
        const drawX = cursor + prefixWidth;

        ctx.font = font;
        if (drawText && animateChars && charAnim) {
          // Per-character path: each glyph gets its own transform so the
          // heading can wave or pop letter by letter. Character advances are
          // normalised to the shaped token width so the line stays aligned.
          const startOffset = revealRange
            ? Math.max(0, revealRange.start - tokenStart)
            : 0;
          const endOffset = revealRange
            ? Math.min(tokenLength, revealRange.end - tokenStart)
            : tokenLength;
          const charWidths = tokenChars.map((char) => ctx.measureText(char).width);
          const totalCharWidth =
            charWidths.reduce((sum, width) => sum + width, 0) || 1;
          const widthScale = tokenWidth / totalCharWidth;
          let charCursor = cursor;
          for (let charIndex = 0; charIndex < tokenLength; charIndex += 1) {
            const charWidth = charWidths[charIndex] * widthScale;
            const char = tokenChars[charIndex];
            const visible = charIndex >= startOffset && charIndex < endOffset;
            if (visible && char.trim()) {
              const state = charAnimationState(
                charAnim.type,
                charAnim.elapsed,
                tokenStart + charIndex,
                charAnim.amplitude,
                charAnim.speed,
                charAnim.delay
              );
              ctx.save();
              ctx.translate(
                charCursor + charWidth / 2 + state.offsetX,
                lineY + state.offsetY
              );
              if (state.rotation) ctx.rotate((state.rotation * Math.PI) / 180);
              if (state.scale !== 1) ctx.scale(state.scale, state.scale);
              ctx.textAlign = 'center';
              if (mode === 'outerStroke') {
                ctx.lineWidth = style.outerStrokeWidth || 0;
                ctx.strokeStyle = style.outerStrokeColor || 'transparent';
                if (ctx.lineWidth > 0) ctx.strokeText(char, 0, 0);
              } else if (mode === 'innerStroke') {
                ctx.lineWidth = style.strokeWidth || 0;
                ctx.strokeStyle = style.strokeColor || 'transparent';
                if (ctx.lineWidth > 0) ctx.strokeText(char, 0, 0);
              } else {
                ctx.fillStyle = token.highlightColor || style.textColor || '#ffffff';
                ctx.fillText(char, 0, 0);
              }
              ctx.restore();
            }
            charCursor += charWidth;
          }
          ctx.textAlign = 'left';
        } else if (drawText) {
          if (mode === 'outerStroke') {
            ctx.lineWidth = style.outerStrokeWidth || 0;
            ctx.strokeStyle = style.outerStrokeColor || 'transparent';
            if (ctx.lineWidth > 0) ctx.strokeText(drawText, drawX, lineY);
          } else if (mode === 'innerStroke') {
            ctx.lineWidth = style.strokeWidth || 0;
            ctx.strokeStyle = style.strokeColor || 'transparent';
            if (ctx.lineWidth > 0) ctx.strokeText(drawText, drawX, lineY);
          } else {
            ctx.fillStyle = token.highlightColor || style.textColor || '#ffffff';
            ctx.fillText(drawText, drawX, lineY);
            if (style.underline || style.strikethrough) {
              const decorationWidth = ctx.measureText(drawText).width;
              const thickness = Math.max(1, (style.fontSize || 48) * 0.055);
              if (style.underline) {
                ctx.fillRect(
                  drawX,
                  lineY + (style.fontSize || 48) * 0.39,
                  decorationWidth,
                  thickness
                );
              }
              if (style.strikethrough) {
                ctx.fillRect(drawX, lineY - thickness / 2, decorationWidth, thickness);
              }
            }
          }
        }

        if (token.reading && rubyMode === 'above' && tokenFullyVisible) {
          ctx.font = rubyFont;
          const rubyX = cursor + tokenWidth / 2;
          if (mode === 'outerStroke') {
            const lw = Math.max(2, (style.outerStrokeWidth || 0) * 0.55);
            ctx.lineWidth = lw;
            ctx.strokeStyle = style.outerStrokeColor || 'transparent';
            ctx.textAlign = 'center';
            ctx.strokeText(token.reading, rubyX, rubyY);
          } else if (mode === 'innerStroke') {
            const lw = Math.max(1, (style.strokeWidth || 0) * 0.55);
            ctx.lineWidth = lw;
            ctx.strokeStyle = style.strokeColor || 'transparent';
            ctx.textAlign = 'center';
            ctx.strokeText(token.reading, rubyX, rubyY);
          } else {
            ctx.fillStyle = style.textColor || '#ffffff';
            ctx.textAlign = 'center';
            ctx.fillText(token.reading, rubyX, rubyY);
          }
          ctx.textAlign = 'left';
          ctx.font = font;
        }
        cursor += tokenWidth + letterSpacing;
        tokenStart += tokenLength;
      });
    };

    // Outer stroke gets the drop shadow (classic double-stroke look).
    if ((style.outerStrokeWidth || 0) > 0) {
      applyShadow();
      drawLayer('outerStroke');
      clearShadow();
    }
    if ((style.strokeWidth || 0) > 0) drawLayer('innerStroke');
    if ((style.outerStrokeWidth || 0) <= 0) {
      applyShadow();
      drawLayer('fill');
      clearShadow();
    } else {
      drawLayer('fill');
    }
  });

  ctx.restore();
}

function drawTerminalWindow(
  ctx: CanvasRenderingContext2D,
  width: number,
  terminal: { cmd: string; output?: string }
) {
  ctx.save();
  const termW = Math.min(1240, width * 0.72);
  const termH = terminal.output ? 360 : 200;
  const termX = (width - termW) / 2;
  const termY = 90;

  ctx.shadowColor = 'rgba(0, 0, 0, 0.7)';
  ctx.shadowBlur = 32;
  ctx.shadowOffsetY = 12;
  ctx.fillStyle = 'rgba(15, 17, 21, 0.94)';
  roundRectPath(ctx, termX, termY, termW, termH, 16);
  ctx.fill();

  ctx.shadowColor = 'transparent';
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.12)';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  const headerH = 42;
  ctx.fillStyle = 'rgba(255, 255, 255, 0.04)';
  roundRectPath(ctx, termX, termY, termW, headerH, [16, 16, 0, 0]);
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(termX, termY + headerH);
  ctx.lineTo(termX + termW, termY + headerH);
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
  ctx.lineWidth = 1;
  ctx.stroke();

  const dotY = termY + headerH / 2;
  [
    { x: termX + 22, color: '#ff5f56' },
    { x: termX + 42, color: '#ffbd2e' },
    { x: termX + 62, color: '#27c93f' },
  ].forEach((dot) => {
    ctx.beginPath();
    ctx.arc(dot.x, dotY, 6, 0, Math.PI * 2);
    ctx.fillStyle = dot.color;
    ctx.fill();
  });

  ctx.fillStyle = 'rgba(255, 255, 255, 0.45)';
  ctx.font = '600 13px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('bash ~ terminal', termX + termW / 2, dotY);

  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  const contentX = termX + 28;
  const contentY = termY + headerH + 20;
  ctx.font = '700 24px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillStyle = '#10b981';
  ctx.fillText('❯ ', contentX, contentY);
  const promptWidth = ctx.measureText('❯ ').width;

  ctx.fillStyle = '#f8fafc';
  ctx.font = '600 24px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillText(terminal.cmd, contentX + promptWidth, contentY);

  if (terminal.output) {
    const outY = contentY + 36;
    ctx.fillStyle = '#94a3b8';
    ctx.font = '500 20px ui-monospace, SFMono-Regular, Menlo, monospace';
    terminal.output
      .split('\n')
      .slice(0, 7)
      .forEach((line, index) => {
        ctx.fillText(line, contentX, outY + index * 28);
      });
  }
  ctx.restore();
}

export interface CharacterLayout {
  character: Character;
  /** Visible-pixel rectangle used for outlines, hit testing and scaling. */
  x: number;
  y: number;
  width: number;
  height: number;
  /** Full source-image rectangle, including transparent margins, used for drawing. */
  imageX: number;
  imageY: number;
  imageWidth: number;
  imageHeight: number;
  flipped: boolean;
  /** Degrees rotated around the bottom-center anchor (from voice keyframes). */
  rotation: number;
}

interface CharacterSprite {
  character: Character;
  charVoice: VoiceItem | undefined;
  idleImg: HTMLImageElement | null;
  activeImg: HTMLImageElement;
  isSpeaking: boolean;
}

/**
 * Vowel spoken at a given offset into a voice line, or null while the mouth
 * is closed (silence, nasal consonants, the release tail of a long vowel).
 * When VOICEVOX/AquesTalk phoneme timings are available we follow the actual
 * vowels — smoothed so the mouth never flickers per-mora; otherwise fall back
 * to the original rhythmic flap, reported as 'a'.
 */

interface MouthSegment {
  time: number;
  end: number;
  vowel: 'a' | 'i' | 'u' | 'e' | 'o' | null;
}

const mouthTimelineCache = new WeakMap<object, MouthSegment[]>();

/** Vowels shorter than this keep the previous mouth (no per-mora flicker). */
const MIN_VOWEL_HOLD = 0.11;
/** Long vowels release (mouth closes) slightly before the next one starts. */
const MOUTH_RELEASE = 0.05;

/** 口パクのパタパタ抑制：キャラクターごとに直前の口パク母音と切り替え時刻を保持 */
const mouthLatchMap = new Map<string, { vowel: string; switchedAt: number }>();
const MOUTH_HOLD_MS = 140;

function mouthTimelineFor(voice: VoiceItem | undefined): MouthSegment[] | null {
  const phonemes = voice?.phonemes as Array<{ time: number; vowel: string }> | undefined;
  if (!phonemes || phonemes.length === 0) return null;
  const cached = mouthTimelineCache.get(voice as object);
  if (cached) return cached;

  const segments: MouthSegment[] = [];
  for (let index = 0; index < phonemes.length; index += 1) {
    const phoneme = phonemes[index];
    const start = phoneme.time;
    const end = index + 1 < phonemes.length ? phonemes[index + 1].time : start + 0.3;
    const vowel = (['a', 'i', 'u', 'e', 'o'] as const).includes(phoneme.vowel as 'a')
      ? (phoneme.vowel as 'a' | 'i' | 'u' | 'e' | 'o')
      : null;
    const previous = segments[segments.length - 1];
    if (previous && previous.vowel === vowel) {
      previous.end = end; // merge runs of the same vowel
      continue;
    }
    if (previous && end - start < MIN_VOWEL_HOLD) {
      previous.end = end; // too brief to articulate: hold the previous mouth
      continue;
    }
    segments.push({ time: start, end, vowel });
  }
  mouthTimelineCache.set(voice as object, segments);
  return segments;
}

function currentVowelAt(voice: VoiceItem | undefined, localTime: number): 'a' | 'i' | 'u' | 'e' | 'o' | null {
  const timeline = mouthTimelineFor(voice);
  if (!timeline) {
    return Math.floor(localTime * 6.5) % 4 !== 0 ? 'a' : null;
  }
  if (localTime < timeline[0].time - 0.02) return null;
  for (const segment of timeline) {
    if (localTime >= segment.time && localTime < segment.end) {
      if (segment.vowel === null) return null;
      // Natural articulation: release long vowels just before they end.
      if (segment.end - segment.time > 0.14 && segment.end - localTime < MOUTH_RELEASE) {
        return null;
      }
      return segment.vowel;
    }
  }
  return null;
}

/**
 * Resolve which tachie is actually visible in each slot. The renderer shows
 * one character per left/center/right slot: the active speaker, the most
 * recent speaker in that slot, or the first character assigned there.
 */
function resolveCharacterSprites(
  options: OverlayRenderOptions,
  activeVoice: VoiceItem | undefined,
  voices: VoiceItem[]
): CharacterSprite[] {
  const { time, characters, isPlaying } = options;
  const slots: Record<'left' | 'right' | 'center', Character[]> = {
    left: [],
    right: [],
    center: [],
  };
  const ordered = [...characters].sort((a, b) => (a.zIndex ?? 0) - (b.zIndex ?? 0));
  ordered.forEach((char) => {
    if (char.position === 'hidden' || !char.avatar?.idle) return;
    if (slots[char.position]) slots[char.position].push(char);
  });

  const sprites: CharacterSprite[] = [];

  (Object.keys(slots) as Array<'left' | 'right' | 'center'>).forEach((pos) => {
    const charsInSlot = slots[pos];
    if (charsInSlot.length === 0) return;

    const speakingChar = charsInSlot.find((c) => c.id === activeVoice?.characterId);
    const char = speakingChar || charsInSlot[0];
    if (!char) return;

    const charVoice = voices
      .filter((v) => v.characterId === char.id && time >= v.startTime && time < v.startTime + v.duration)
      .sort((a, b) => b.startTime - a.startTime)[0];
    const isSpeaking = Boolean(charVoice);
    // Mid-speech expression keys (expressionTimeline) override the base
    // expression as time passes, so a character can react "at this word".
    const expression = isSpeaking ? resolveExpressionAt(charVoice, time) : 'default';
    const exprImg = expression !== 'default' ? getCachedImage(char.avatar.expressions?.[expression]) : null;
    const speakingImg = getCachedImage(char.avatar.speaking);
    const idleImg = getCachedImage(char.avatar.idle);
    const blinkingImg = getCachedImage(char.avatar.blinking);
    const baseIdle = exprImg || idleImg;

    // Deterministic blink: every ~3.8s for ~160ms.
    const seed = (char.id.split('').reduce((acc, c) => acc + c.charCodeAt(0), 0) * 0.7) % 3.8;
    const blinkCycle = (time + seed) % 3.8;
    const isBlinking = !isSpeaking && blinkCycle < 0.16;

    const allowLipFlap = Boolean(
      char.avatar.lipFlap ??
        (char.id === 'zundamon' || char.id === 'reimu' || char.id === 'marisa')
    );

    // Vowel mouth sprites: when configured, talking follows the actual
    // phoneme vowels (a/i/u/e/o). A per-character latch holds each mouth for
    // at least MOUTH_HOLD_MS so the mouth does not flicker per-mora at 60fps.
    const mouthSprites = char.avatar.mouths ?? {};
    const hasMouthSprites = Object.values(mouthSprites).some(Boolean);

    let activeImg: HTMLImageElement | null = null;
    if (isSpeaking) {
      // A static expression used to suppress every mouth sprite, making most
      // explanatory lines look completely frozen. Smile is the normal talking
      // pose in the bundled Yukkuri sets, so keep lip sync enabled for it;
      // genuinely different reaction poses still take priority.
      if (expression !== 'default' && expression !== 'smile' && exprImg) {
        activeImg = exprImg;
      } else if (hasMouthSprites) {
        // mouthStyle controls how busy the mouth is while talking:
        //  - 'still'  : hold a slightly-open mouth for the whole line (default;
        //               per-mora mouth switching reads as uncanny at yukkuri pace)
        //  - 'subtle' : slow gentle open/close (~1.6 Hz) between idle and mouth 'a'
        //  - 'vowel'  : follow the actual phoneme vowels (kept for realism fans)
        const mouthStyle = char.mouthStyle ?? 'still';
        const openKey = char.mouthOpenSprite ?? 'a';
        const openSprite = (mouthSprites as Record<string, string>)[openKey];
        if (mouthStyle === 'vowel') {
          const vowel = currentVowelAt(charVoice, time - (charVoice?.startTime ?? time));
          const nowMs = time * 1000;
          const latched = mouthLatchMap.get(char.id);
          let targetVowel: string | null = null;
          if (latched && vowel && latched.vowel === vowel) {
            targetVowel = latched.vowel;
          } else if (latched && vowel && nowMs - latched.switchedAt < MOUTH_HOLD_MS) {
            targetVowel = latched.vowel;
          } else if (vowel) {
            mouthLatchMap.set(char.id, { vowel, switchedAt: nowMs });
            targetVowel = vowel;
          }
          const mouthSprite =
            targetVowel && hasMouthSprites
              ? (mouthSprites as Record<string, string>)[targetVowel]
              : undefined;
          activeImg = (mouthSprite ? getCachedImage(mouthSprite) : null) || baseIdle;
        } else if (mouthStyle === 'subtle' && openSprite) {
          const flapHz = char.mouthFlapHz ?? 1.6;
          const t = time - (charVoice?.startTime ?? time);
          const mouthOpen = Math.sin(t * Math.PI * 2 * flapHz) > -0.15;
          const sprite = mouthOpen ? openSprite : char.avatar.idle;
          activeImg = (sprite ? getCachedImage(sprite) : null) || baseIdle;
        } else {
          const sprite = openSprite ?? char.avatar.idle;
          activeImg = (sprite ? getCachedImage(sprite) : null) || baseIdle;
        }
      } else if (speakingImg) {
        if (isPlaying && allowLipFlap) {
          const isMouthOpen = currentVowelAt(charVoice, time - charVoice.startTime) !== null;
          activeImg = isMouthOpen ? speakingImg : idleImg || speakingImg;
        } else {
          activeImg = speakingImg;
        }
      } else {
        activeImg = baseIdle;
      }
    } else if (isBlinking && blinkingImg) {
      activeImg = blinkingImg;
    } else {
      activeImg = idleImg || baseIdle;
    }
    if (!activeImg) return;

    sprites.push({ character: char, charVoice, idleImg, activeImg, isSpeaking });
  });

  return sprites;
}

function computeCharacterLayout(
  sprite: CharacterSprite,
  options: OverlayRenderOptions,
  withAnimation: boolean
): CharacterLayout & { alpha: number } {
  const { time, width, height, isPlaying } = options;
  const { character: char, charVoice, idleImg, activeImg, isSpeaking } = sprite;

  let animOffsetX = 0;
  let animOffsetY = 0;
  let animScale = 1;
  let kfRotation = 0;
  let alpha = 1;
  if (withAnimation && isSpeaking && isPlaying && charVoice) {
    const progress = time - charVoice.startTime;
    const anim = charVoice.anim || 'none';
    if (anim === 'bounce' || anim === 'none') {
      animOffsetY = 0;
    } else if ((anim === 'pop' || anim === 'punch' || anim === 'zoom') && progress < 0.24) {
      animScale = 1 + Math.sin((progress / 0.24) * Math.PI) * 0.12;
    } else if ((anim === 'shake' || anim === 'screen-shake' || anim === 'impact') && progress < 0.35) {
      animOffsetX = Math.sin(progress * 50) * 10 * (1 - progress / 0.35);
    } else if (anim === 'slide' && progress < 0.3) {
      animOffsetX = -(1 - progress / 0.3) * 60;
    } else if (anim === 'fade' && progress < 0.3) {
      alpha = Math.max(0, progress / 0.3);
    }
  }

  // Voice keyframes drive the character as a screen-percent offset from its
  // base position (scale is a multiplier, rotation in degrees). Unlike the
  // built-in `anim` presets these run even while paused, so the preview
  // matches the exported pose frame-for-frame.
  if (charVoice?.keyframes?.length) {
    const localTime = Math.max(
      0,
      Math.min(charVoice.duration, time - charVoice.startTime)
    );
    const kf = sampleKeyframes(
      charVoice.keyframes,
      localTime,
      { x: 0, y: 0, scale: 1, rotation: 0, opacity: 1 }
    );
    animOffsetX += (kf.x / 100) * width;
    animOffsetY += (kf.y / 100) * height;
    animScale *= kf.scale;
    kfRotation = kf.rotation;
    alpha *= kf.opacity;
  }

  // Gentle continuous idle motion keeps the tachie alive without distracting
  // from the lip sync. Amplitudes are authored at 1080p and scale with output.
  const idle = characterIdleState(
    char.idleMotion,
    time,
    characterPhaseSeed(char.id),
    char.idleMotionAmount,
    char.idleMotionSpeed
  );
  const pixelScale = height / 1080;
  animOffsetX += idle.offsetX * pixelScale;
  animOffsetY += idle.offsetY * pixelScale;
  animScale *= idle.scale;
  kfRotation += idle.rotation;

  const baseScale = (charVoice?.scale ?? char.scale ?? 1) * animScale;
  const contentSource = idleImg && idleImg.naturalWidth ? idleImg : activeImg;
  const sourceWidth = contentSource.naturalWidth || activeImg.naturalWidth;
  const sourceHeight = contentSource.naturalHeight || activeImg.naturalHeight;
  const baseRatio = sourceWidth && sourceHeight ? sourceWidth / sourceHeight : 1;
  // 全身素材(縦長)なら画面の72%、バストアップ素材なら55%を基準にアスペクト比に応じて最適スケールを自動算出
  const targetHeightPercent = baseRatio <= 0.65 ? 0.72 : Math.max(0.54, 0.72 - (baseRatio - 0.65) * 0.35);
  const imageHeight = height * targetHeightPercent * baseScale;
  const imageWidth = baseRatio * imageHeight;

  let imageX = 60;
  if (char.customX !== undefined) {
    imageX = Math.max(-imageWidth + 60, Math.min(width - 60, char.customX));
  } else if (char.position === 'right') {
    imageX = width - imageWidth - 60;
  } else if (char.position === 'center') {
    imageX = (width - imageWidth) / 2;
  }
  imageX += animOffsetX;

  let imageY = height - imageHeight;
  if (char.customY !== undefined) {
    imageY = Math.max(-imageHeight * 0.2, Math.min(height - 80, char.customY));
  }
  imageY += animOffsetY;

  // Keep customX/customY anchored to the full source image (the behaviour
  // stored projects were authored with), while exposing a tight visible-pixel
  // rectangle for selection, hit testing and direct scaling.
  const contentBounds = getImageContentBounds(contentSource);
  const contentWidthRatio = Math.max(0.001, contentBounds.right - contentBounds.left);
  const contentHeightRatio = Math.max(0.001, contentBounds.bottom - contentBounds.top);
  const flipped =
    charVoice?.flipH !== undefined ? Boolean(charVoice.flipH) : Boolean(char.flipH || char.flipX);
  // A flipped sprite is mirrored inside its image rect, so the transparent
  // margins swap sides. Mirror the horizontal content offset to keep the
  // selection frame and hit area on the pixels that are actually drawn.
  const contentLeftRatio = flipped ? 1 - contentBounds.right : contentBounds.left;
  const contentX = imageX + contentLeftRatio * imageWidth;
  const contentY = imageY + contentBounds.top * imageHeight;
  const contentWidth = Math.max(1, contentWidthRatio * imageWidth);
  const contentHeight = Math.max(1, contentHeightRatio * imageHeight);

  return {
    character: char,
    x: contentX,
    y: contentY,
    width: contentWidth,
    height: contentHeight,
    imageX,
    imageY,
    imageWidth,
    imageHeight,
    flipped,
    alpha,
    rotation: kfRotation,
  };
}

/**
 * Returns the on-screen rectangles of the tachie currently visible at `time`.
 * The preview uses this for drag-to-position hit testing.
 */
export function getCharacterLayouts(options: OverlayRenderOptions): CharacterLayout[] {
  if (options.showCharacters === false) return [];
  if (!isTrackVisible(options.tracks, 'character')) return [];
  const visibleItems = options.items.filter((item) => !item.hidden);
  const voices = visibleItems.filter((item): item is VoiceItem => item.type === 'voice');
  const activeVoice = activeVoiceAt(visibleItems, options.time);
  return resolveCharacterSprites(options, activeVoice, voices).map((sprite) => {
    const layout = computeCharacterLayout(sprite, options, false);
    return {
      character: layout.character,
      x: layout.x,
      y: layout.y,
      width: layout.width,
      height: layout.height,
      imageX: layout.imageX,
      imageY: layout.imageY,
      imageWidth: layout.imageWidth,
      imageHeight: layout.imageHeight,
      flipped: layout.flipped,
      rotation: layout.rotation,
    };
  });
}

/** Cache of white-tinted silhouettes used to draw a solid outline behind sprites. */
const silhouetteCache = new WeakMap<
  HTMLImageElement,
  Map<string, HTMLCanvasElement>
>();

function getSilhouetteCanvas(img: HTMLImageElement, color: string): HTMLCanvasElement | null {
  if (!img.naturalWidth || !img.naturalHeight) return null;
  let byColor = silhouetteCache.get(img);
  if (!byColor) {
    byColor = new Map();
    silhouetteCache.set(img, byColor);
  }
  const hit = byColor.get(color);
  if (hit) return hit;

  const canvas = document.createElement('canvas');
  canvas.width = img.naturalWidth;
  canvas.height = img.naturalHeight;
  const cctx = canvas.getContext('2d');
  if (!cctx) return null;
  cctx.drawImage(img, 0, 0);
  // Keep only the alpha of the sprite, filled with the outline color.
  cctx.globalCompositeOperation = 'source-in';
  cctx.fillStyle = color;
  cctx.fillRect(0, 0, canvas.width, canvas.height);
  byColor.set(color, canvas);
  return canvas;
}

function drawCharacters(
  ctx: CanvasRenderingContext2D,
  options: OverlayRenderOptions,
  activeVoice: VoiceItem | undefined,
  voices: VoiceItem[]
) {
  const sprites = resolveCharacterSprites(options, activeVoice, voices);
  sprites.forEach((sprite) => {
    const layout = computeCharacterLayout(sprite, options, true);
    const { activeImg, isSpeaking } = sprite;

    ctx.save();
    // Only dim non-speaking characters when multiple characters are present to indicate who is speaking.
    // Solo characters are kept at full brightness so they do not flicker/flash between sentences.
    const shouldDim = sprites.length > 1 && !isSpeaking;
    ctx.filter = shouldDim ? 'brightness(0.88)' : 'none';
    ctx.globalAlpha = layout.alpha;

    const activeW = activeImg.naturalWidth;
    const activeH = activeImg.naturalHeight;
    const activeRatio = activeW && activeH ? activeW / activeH : layout.imageWidth / Math.max(1, layout.imageHeight);
    const baseRatio = layout.imageWidth / Math.max(1, layout.imageHeight);

    let drawWidth = layout.imageWidth;
    let drawHeight = layout.imageHeight;
    let drawX = layout.imageX;
    const drawY = layout.imageY;

    // Preserve natural aspect ratio if active image dimensions differ from base layout
    if (Math.abs(activeRatio - baseRatio) > 0.01) {
      drawWidth = drawHeight * activeRatio;
      drawX = layout.imageX + (layout.imageWidth - drawWidth) / 2;
    }

    // Voice keyframe rotation pivots around the bottom-center of the sprite,
    // so the tachie leans/swings like it is standing on the ground.
    if (layout.rotation) {
      const anchorX = drawX + drawWidth / 2;
      const anchorY = drawY + drawHeight;
      ctx.translate(anchorX, anchorY);
      ctx.rotate((layout.rotation * Math.PI) / 180);
      ctx.translate(-anchorX, -anchorY);
    }

    // Solid colored outline ("白縁") behind the sprite: the silhouette is
    // stamped along two rings so the band stays continuous at any thickness.
    const edgeWidth = sprite.character.edgeWidth ?? 0;
    const edgeColor = sprite.character.edgeColor || '#ffffff';
    const drawSprite = (x: number, y: number, w: number, h: number) => {
      if (edgeWidth > 0) {
        const sil = getSilhouetteCanvas(activeImg, edgeColor);
        if (sil) {
          const steps = 16;
          for (let i = 0; i < steps; i += 1) {
            const angle = (i / steps) * Math.PI * 2;
            ctx.drawImage(sil, x + Math.cos(angle) * edgeWidth, y + Math.sin(angle) * edgeWidth, w, h);
          }
          for (let i = 0; i < steps; i += 1) {
            const angle = ((i + 0.5) / steps) * Math.PI * 2;
            ctx.drawImage(sil, x + Math.cos(angle) * edgeWidth * 0.5, y + Math.sin(angle) * edgeWidth * 0.5, w, h);
          }
        }
      }
      ctx.drawImage(activeImg, x, y, w, h);
    };

    if (layout.flipped) {
      ctx.translate(drawX + drawWidth, 0);
      ctx.scale(-1, 1);
      drawSprite(0, drawY, drawWidth, drawHeight);
    } else {
      drawSprite(drawX, drawY, drawWidth, drawHeight);
    }
    ctx.restore();
  });
}

function drawShapeItem(
  ctx: CanvasRenderingContext2D,
  item: ShapeItem,
  time: number
): void {
  const motion = computeItemMotion(item, time);
  const transform = resolveItemTransform(item, time);
  if (motion.alpha <= 0.001 || transform.opacity <= 0.001) return;

  const width = Math.max(1, item.width);
  const height = Math.max(1, item.height);
  const strokeWidth = Math.max(0, item.strokeWidth ?? 0);

  ctx.save();
  const filter = buildCanvasFilter(item.effects);
  if (filter !== 'none') ctx.filter = filter;
  ctx.globalCompositeOperation = canvasBlendMode(item.blendMode);
  ctx.globalAlpha = transform.opacity * motion.alpha;
  ctx.translate(
    transform.x + width / 2 + motion.offsetX,
    transform.y + height / 2 + motion.offsetY
  );
  if (transform.rotation) ctx.rotate((transform.rotation * Math.PI) / 180);
  ctx.scale(motion.scale * transform.scale, motion.scale * transform.scale);

  const halfWidth = width / 2;
  const halfHeight = height / 2;
  let strokeOnly = false;

  if (item.shape === 'ellipse') {
    ctx.beginPath();
    ctx.ellipse(0, 0, halfWidth, halfHeight, 0, 0, Math.PI * 2);
  } else if (item.shape === 'triangle') {
    ctx.beginPath();
    ctx.moveTo(0, -halfHeight);
    ctx.lineTo(halfWidth, halfHeight);
    ctx.lineTo(-halfWidth, halfHeight);
    ctx.closePath();
  } else if (item.shape === 'arrow') {
    const shaftHeight = height * 0.42;
    const headWidth = Math.min(width * 0.42, height * 0.9);
    ctx.beginPath();
    ctx.moveTo(-halfWidth, -shaftHeight / 2);
    ctx.lineTo(halfWidth - headWidth, -shaftHeight / 2);
    ctx.lineTo(halfWidth - headWidth, -halfHeight);
    ctx.lineTo(halfWidth, 0);
    ctx.lineTo(halfWidth - headWidth, halfHeight);
    ctx.lineTo(halfWidth - headWidth, shaftHeight / 2);
    ctx.lineTo(-halfWidth, shaftHeight / 2);
    ctx.closePath();
  } else if (item.shape === 'line') {
    strokeOnly = true;
    ctx.beginPath();
    ctx.moveTo(-halfWidth, 0);
    ctx.lineTo(halfWidth, 0);
  } else if (item.shape === 'star') {
    const points = 5;
    const innerRatio = 0.42;
    ctx.beginPath();
    for (let i = 0; i < points * 2; i++) {
      const angle = -Math.PI / 2 + (i * Math.PI) / points;
      const ratio = i % 2 === 0 ? 1 : innerRatio;
      const x = Math.cos(angle) * halfWidth * ratio;
      const y = Math.sin(angle) * halfHeight * ratio;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.closePath();
  } else if (item.shape === 'speech') {
    const radius = Math.min(
      Math.max(0, item.cornerRadius ?? 24),
      Math.min(width, height) / 2
    );
    const tailHeight = Math.min(height * 0.22, 56);
    const bodyBottom = halfHeight - tailHeight;
    const tailLeft = -halfWidth + width * 0.22;
    const tailRight = tailLeft + width * 0.12;
    const tailTipX = tailLeft - width * 0.02;
    ctx.beginPath();
    ctx.moveTo(-halfWidth + radius, -halfHeight);
    ctx.lineTo(halfWidth - radius, -halfHeight);
    ctx.quadraticCurveTo(halfWidth, -halfHeight, halfWidth, -halfHeight + radius);
    ctx.lineTo(halfWidth, bodyBottom - radius);
    ctx.quadraticCurveTo(halfWidth, bodyBottom, halfWidth - radius, bodyBottom);
    ctx.lineTo(tailRight, bodyBottom);
    ctx.lineTo(tailTipX, halfHeight);
    ctx.lineTo(tailLeft, bodyBottom);
    ctx.lineTo(-halfWidth + radius, bodyBottom);
    ctx.quadraticCurveTo(-halfWidth, bodyBottom, -halfWidth, bodyBottom - radius);
    ctx.lineTo(-halfWidth, -halfHeight + radius);
    ctx.quadraticCurveTo(-halfWidth, -halfHeight, -halfWidth + radius, -halfHeight);
    ctx.closePath();
  } else if (item.shape === 'burst') {
    strokeOnly = true;
    const rays = 32;
    const innerRatio = 0.22;
    const angleOffset = Math.sin(time * 35) * 0.05;
    ctx.beginPath();
    for (let i = 0; i < rays; i++) {
      const angle = (i / rays) * Math.PI * 2 + angleOffset;
      const seed = Math.sin(i * 12.9898 + Math.floor(time * 14)) * 0.12;
      const outerRatio = Math.max(0.6, (i % 2 === 0 ? 1 : 0.86) + seed);
      ctx.moveTo(
        Math.cos(angle) * halfWidth * innerRatio,
        Math.sin(angle) * halfHeight * innerRatio
      );
      ctx.lineTo(
        Math.cos(angle) * halfWidth * outerRatio,
        Math.sin(angle) * halfHeight * outerRatio
      );
    }
  } else {
    const radius = Math.min(
      Math.max(0, item.cornerRadius ?? 0),
      Math.min(width, height) / 2
    );
    roundRectPath(ctx, -halfWidth, -halfHeight, width, height, radius);
  }

  if (!strokeOnly && item.fillColor && item.fillColor !== 'transparent' && item.fillColor !== 'none') {
    ctx.fillStyle = item.fillColor;
    ctx.fill();
  }
  const visibleStrokeWidth = strokeOnly ? Math.max(2, strokeWidth || 6) : strokeWidth;
  if (visibleStrokeWidth > 0 && (item.strokeColor || strokeOnly)) {
    ctx.lineWidth = visibleStrokeWidth;
    ctx.strokeStyle = item.strokeColor || '#ffffff';
    ctx.lineJoin = 'round';
    ctx.lineCap = strokeOnly ? 'round' : 'butt';
    ctx.stroke();
  }
  ctx.restore();
}

function drawImageItem(
  ctx: CanvasRenderingContext2D,
  item: ImageItem,
  time: number
): void {
  const img = getCachedImage(item.src);
  if (!img) return;
  const motion = computeItemMotion(item, time);
  const transform = resolveItemTransform(item, time);
  if (motion.alpha <= 0.001 || transform.opacity <= 0.001) return;
  ctx.save();
  const filter = buildCanvasFilter(item.effects);
  if (filter !== 'none') ctx.filter = filter;
  ctx.globalCompositeOperation = canvasBlendMode(item.blendMode);
  ctx.globalAlpha = transform.opacity * motion.alpha;
  ctx.translate(
    transform.x + item.width / 2 + motion.offsetX,
    transform.y + item.height / 2 + motion.offsetY
  );
  if (transform.rotation) ctx.rotate((transform.rotation * Math.PI) / 180);
  ctx.scale(
    motion.scale * transform.scale * (item.flipH ? -1 : 1),
    motion.scale * transform.scale
  );
  ctx.drawImage(img, -item.width / 2, -item.height / 2, item.width, item.height);
  ctx.restore();
}

/**
 * Draw one frame of a frame-expanded PiP video clip. The headless renderer
 * pre-extracts the clip to PNG frames (item.framesDir) and supplies the
 * synchronous loader via options; without it this is a no-op, so live
 * preview / GUI builds are unaffected.
 */
function drawVideoItem(
  ctx: CanvasRenderingContext2D,
  item: VideoItem,
  time: number,
  options: OverlayRenderOptions
): void {
  const loader = options.videoFrameLoader;
  const count = item.framesCount ?? 0;
  if (!loader || !item.framesDir || count <= 0) return;
  const fps = item.framesFps && item.framesFps > 0 ? item.framesFps : 30;
  const index = Math.max(0, Math.min(count - 1, Math.floor((time - item.startTime) * fps)));
  const img = loader(item, index);
  if (!img) return;
  const motion = computeItemMotion(item, time);
  const transform = resolveItemTransform(item, time);
  if (motion.alpha <= 0.001 || transform.opacity <= 0.001) return;
  const drawW = item.width ?? options.width;
  const drawH = item.height ?? options.height;
  ctx.save();
  const filter = buildCanvasFilter(item.effects);
  if (filter !== 'none') ctx.filter = filter;
  ctx.globalCompositeOperation = canvasBlendMode(item.blendMode);
  ctx.globalAlpha = transform.opacity * motion.alpha;
  const cx = (item.x ?? 0) + drawW / 2 + motion.offsetX;
  const cy = (item.y ?? 0) + drawH / 2 + motion.offsetY;
  ctx.translate(cx, cy);
  if (transform.rotation || item.rotation) {
    ctx.rotate(((transform.rotation || 0) + (item.rotation || 0)) * (Math.PI / 180));
  }
  ctx.scale(motion.scale * transform.scale, motion.scale * transform.scale);
  // cover: fill the rect and crop overflow; contain/stretch: letterbox / stretch
  const imgW = (img as { width?: number; videoWidth?: number }).width
    ?? (img as { videoWidth?: number }).videoWidth ?? 0;
  const imgH = (img as { height?: number; videoHeight?: number }).height
    ?? (img as { videoHeight?: number }).videoHeight ?? 0;
  let w = drawW;
  let h = drawH;
  const fit = item.fit ?? 'cover';
  if (fit !== 'stretch' && imgW > 0 && imgH > 0) {
    const scale = fit === 'cover'
      ? Math.max(drawW / imgW, drawH / imgH)
      : Math.min(drawW / imgW, drawH / imgH);
    w = imgW * scale;
    h = imgH * scale;
  }
  ctx.drawImage(img as never, -w / 2, -h / 2, w, h);
  ctx.restore();
}

function drawTextItem(
  ctx: CanvasRenderingContext2D,
  item: TextItem,
  time: number,
  frameWidth: number,
  frameHeight: number
): void {
  const motion = computeItemMotion(item, time);
  const transform = resolveItemTransform(item, time);
  if (motion.alpha <= 0.001 || transform.opacity <= 0.001) return;
  ctx.save();
  const filter = buildCanvasFilter(item.effects);
  if (filter !== 'none') ctx.filter = filter;
  ctx.globalCompositeOperation = canvasBlendMode(item.blendMode);
  drawStyledText(ctx, {
    text: item.text,
    style: item.style,
    centerX: (frameWidth * transform.x) / 100,
    centerY: (frameHeight * transform.y) / 100,
    maxWidth: (frameWidth * (item.widthPercent ?? 80)) / 100,
    align: item.align || item.style.align || 'center',
    opacity: transform.opacity * motion.alpha,
    rotation: transform.rotation,
    offsetX: motion.offsetX,
    offsetY: motion.offsetY,
    scale: motion.scale * transform.scale,
    resolutionScale: Math.max(0.5, frameHeight / 1080),
    canvasHeight: frameHeight,
    reveal:
      (item.displayInterval ?? 0) > 0 || (item.hideInterval ?? 0) > 0
        ? {
            elapsed: time - item.startTime,
            duration: item.duration,
            displayInterval: item.displayInterval,
            displayDirection: item.displayDirection,
            hideInterval: item.hideInterval,
            hideDirection: item.hideDirection,
          }
        : undefined,
    charAnimation:
      item.charAnimation && item.charAnimation !== 'none'
        ? {
            type: item.charAnimation,
            elapsed: Math.max(0, time - item.startTime),
            amplitude: item.charAnimationAmplitude,
            speed: item.charAnimationSpeed,
            delay: item.charAnimationDelay,
          }
        : undefined,
  });
  ctx.restore();
}

export function drawOverlayFrame(ctx: CanvasRenderingContext2D, options: OverlayRenderOptions): void {
  const { width, height, time, items, characters, tracks } = options;
  // High-quality downscaling matters for 4K sources drawn into a smaller
  // preview canvas and for scaled tachie images in the export pass.
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  // Clear the whole backing store even when the caller renders with a scale
  // transform (the preview uses a capped-resolution canvas).
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  ctx.restore();

  const visibleItems = items.filter((item) => !item.hidden);
  const voices = visibleItems.filter((item): item is VoiceItem => item.type === 'voice');
  const activeVoice = activeVoiceAt(visibleItems, time);

  // Screen shake and camera punch zoom (for games, tsukkomi, shock effects)
  let screenShakeX = 0;
  let screenShakeY = 0;
  let screenScale = 1;

  if (activeVoice) {
    const anim = activeVoice.anim || '';
    const progress = time - activeVoice.startTime;
    if ((anim === 'screen-shake' || anim === 'impact') && progress >= 0 && progress < 0.38) {
      const decay = 1 - progress / 0.38;
      const intensity = 20 * decay;
      screenShakeX = Math.sin(progress * 68) * intensity;
      screenShakeY = Math.cos(progress * 88) * (intensity * 0.75);
    } else if ((anim === 'punch' || anim === 'zoom') && progress >= 0 && progress < 0.28) {
      screenScale = 1 + Math.sin((progress / 0.28) * Math.PI) * 0.08;
    }
  }

  ctx.save();
  if (screenShakeX !== 0 || screenShakeY !== 0 || screenScale !== 1) {
    ctx.translate(width / 2 + screenShakeX, height / 2 + screenShakeY);
    ctx.scale(screenScale, screenScale);
    ctx.translate(-width / 2, -height / 2);
  }

  // Draw background video directly onto the canvas so Linux / WebKitGTK
  // compositing bugs cannot hide the video underneath transparent overlays.
  if (options.backgroundVideo && options.backgroundVideo.readyState >= 2) {
    try {
      const video = options.backgroundVideo;
      const sourceWidth = video.videoWidth || width;
      const sourceHeight = video.videoHeight || height;
      const motion = options.backgroundMotion ?? 'none';
      const motionActive = motion !== 'none';
      // Camera moves need extra pixels outside the frame, so they always use
      // a cover crop. A still frame keeps the project's fit setting.
      const fit = motionActive ? 'cover' : options.backgroundFit ?? 'contain';
      if (!motionActive && (fit === 'stretch' || sourceWidth <= 0 || sourceHeight <= 0)) {
        ctx.drawImage(video, 0, 0, width, height);
      } else {
        const scale =
          fit === 'cover'
            ? Math.max(width / sourceWidth, height / sourceHeight)
            : Math.min(width / sourceWidth, height / sourceHeight);
        const drawWidth = sourceWidth * scale;
        const drawHeight = sourceHeight * scale;
        ctx.save();
        ctx.beginPath();
        ctx.rect(0, 0, width, height);
        ctx.clip();
        if (motionActive) {
          const motionState = resolveBackgroundMotion(
            motion,
            options.backgroundMotionAmount ?? 0.12,
            options.time,
            options.duration ?? 0
          );
          const maxShiftX = Math.max(0, (drawWidth * motionState.scale - width) / 2);
          const maxShiftY = Math.max(0, (drawHeight * motionState.scale - height) / 2);
          ctx.translate(
            width / 2 + motionState.shiftX * maxShiftX,
            height / 2 + motionState.shiftY * maxShiftY
          );
          ctx.scale(motionState.scale, motionState.scale);
          ctx.drawImage(video, -drawWidth / 2, -drawHeight / 2, drawWidth, drawHeight);
        } else {
          ctx.drawImage(
            video,
            (width - drawWidth) / 2,
            (height - drawHeight) / 2,
            drawWidth,
            drawHeight
          );
        }
        ctx.restore();
      }
    } catch {}
  }

  const images = isTrackVisible(tracks, 'image')
    ? visibleItems.filter(
        (item): item is ImageItem =>
          item.type === 'image' && time >= item.startTime && time < item.startTime + item.duration
      )
    : [];
  const shapes = isTrackVisible(tracks, 'shape')
    ? visibleItems.filter(
        (item): item is ShapeItem =>
          item.type === 'shape' && time >= item.startTime && time < item.startTime + item.duration
      )
    : [];
  const texts = isTrackVisible(tracks, 'text')
    ? visibleItems.filter(
        (item): item is TextItem =>
          item.type === 'text' && time >= item.startTime && time < item.startTime + item.duration
      )
    : [];
  // Frame-expanded PiP video clips (headless export only — the loader hook is
  // what makes them drawable; live preview composites them elsewhere).
  const videoClips =
    options.videoFrameLoader && isTrackVisible(tracks, 'image')
      ? visibleItems.filter(
          (item): item is VideoItem =>
            item.type === 'video' && !!item.framesDir &&
            time >= item.startTime && time < item.startTime + item.duration
        )
      : [];
  // Images, shapes and telops share one layer space so explicit layer values
  // compose across item types (YMM4-style). Characters sit between the default
  // image (3) and text (4) layers unless an item overrides them.
  const visuals: VisualLayerItem[] = [...images, ...shapes, ...texts, ...videoClips];
  const charactersVisible =
    isTrackVisible(tracks, 'character') && options.showCharacters !== false;
  planVisualLayers(visuals).forEach((step) => {
    if (step.kind === 'characters') {
      if (charactersVisible) drawCharacters(ctx, options, activeVoice, voices);
      return;
    }
    const item = step.item;
    if (item.type === 'shape') {
      drawShapeItem(ctx, item, time);
    } else if (item.type === 'image') {
      drawImageItem(ctx, item, time);
    } else if (item.type === 'video') {
      drawVideoItem(ctx, item, time, options);
    } else {
      drawTextItem(ctx, item, time, width, height);
    }
  });

  if (options.showTerminal !== false && activeVoice?.terminal?.cmd) {
    drawTerminalWindow(ctx, width, activeVoice.terminal);
  }

  if (isTrackVisible(tracks, 'voice') && activeVoice) {
    const speaker = characters.find((c) => c.id === activeVoice.characterId);
    const style: SubtitleStyle = {
      ...FALLBACK_STYLE,
      ...(speaker?.subtitleStyle || {}),
      ...(activeVoice.subtitleOverride || {}),
    };
    // Per-line bubble tweaks: the override carries flat keys because the
    // bubble object itself is nested on the character preset.
    const bubbleOverride = activeVoice.subtitleOverride;
    if (style.bubble && bubbleOverride) {
      style.bubble = { ...style.bubble };
      if (bubbleOverride.bubbleBorderColor) {
        style.bubble.borderColor = bubbleOverride.bubbleBorderColor;
      }
      if (bubbleOverride.bubbleEnabled !== undefined) {
        style.bubble.enabled = bubbleOverride.bubbleEnabled;
      }
      if (bubbleOverride.bubbleTail) {
        style.bubble.tail = {
          ...(style.bubble.tail ?? {}),
          side: bubbleOverride.bubbleTail,
        };
      }
    }
    const subtitleText = subtitleTextAtTime(activeVoice, time);
    if (subtitleText) {
      const motion = computeItemMotion(activeVoice, time);
      if (motion.alpha > 0.001) {
        ctx.save();
        const filter = buildCanvasFilter(activeVoice.effects);
        if (filter !== 'none') ctx.filter = filter;
        const resScale = Math.max(0.5, height / 1080);
        drawStyledText(ctx, {
          text: subtitleText,
          style,
          centerX: ((style.xOffsetPercent ?? 50) / 100) * width,
          centerY: ((100 - (style.yOffsetPercent ?? 10)) / 100) * height,
          maxWidth: width * ((style.maxWidthPercent ?? 90) / 100),
          align: style.align || 'center',
          opacity: motion.alpha,
          offsetX: motion.offsetX,
          offsetY: motion.offsetY,
          scale: motion.scale,
          resolutionScale: resScale,
          canvasHeight: height,
        });
        ctx.restore();
      }
    }
  }

  // Restore screen shake and punch zoom transform
  ctx.restore();

  // White flash overlay
  if (activeVoice) {
    const anim = activeVoice.anim || '';
    const progress = time - activeVoice.startTime;
    if (anim === 'flash' && progress >= 0 && progress < 0.25) {
      const flashAlpha = Math.max(0, (1 - progress / 0.25) * 0.88);
      ctx.save();
      ctx.fillStyle = `rgba(255, 255, 255, ${flashAlpha})`;
      ctx.fillRect(0, 0, width, height);
      ctx.restore();
    }
  }

  if (options.showSafeArea) {
    ctx.save();
    ctx.strokeStyle = 'rgba(138, 180, 248, 0.35)';
    ctx.lineWidth = 2;
    ctx.setLineDash([14, 10]);
    ctx.strokeRect(width * 0.05, height * 0.05, width * 0.9, height * 0.9);
    ctx.restore();
  }
}

export function activeVoiceAtTime(items: TimelineItem[], time: number): VoiceItem | undefined {
  return activeVoiceAt(items, time);
}

export interface SubtitleHitRect {
  itemId: string;
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * On-screen rectangle of the subtitle currently displayed at `time`, computed
 * with the same geometry (bubble padding, canvas clamping) as drawStyledText.
 * Used by the preview to make the subtitle clickable → open its inspector.
 */
export function getSubtitleHitRect(options: {
  items: TimelineItem[];
  characters: Character[];
  time: number;
  width: number;
  height: number;
  measure?: CanvasRenderingContext2D | null;
  tracks?: TrackState[];
}): SubtitleHitRect | null {
  if (options.tracks && !isTrackVisible(options.tracks, 'voice')) return null;
  const visibleItems = options.items.filter((item) => !item.hidden);
  const activeVoice = activeVoiceAt(visibleItems, options.time);
  if (!activeVoice) return null;
  const subtitleText = subtitleTextAtTime(activeVoice, options.time);
  if (!subtitleText) return null;
  const speaker = options.characters.find((c) => c.id === activeVoice.characterId);
  const style: SubtitleStyle = {
    ...FALLBACK_STYLE,
    ...(speaker?.subtitleStyle || {}),
    ...(activeVoice.subtitleOverride || {}),
  };
  const rubyMode = style.rubyDisplay || 'hidden';
  const displayText =
    rubyMode === 'hidden' ? getSubtitleDisplayText(subtitleText) : subtitleText;
  const fontSize = style.fontSize || 60;
  const maxWidth = options.width * ((style.maxWidthPercent ?? 90) / 100);
  const rs = Math.max(0.5, options.height / 1080);
  const letterSpacing = style.letterSpacing ?? 0;
  const lines = options.measure
    ? (() => {
        const font = `${fontPrefix(style)} ${fontSize}px ${style.fontFamily || FALLBACK_STYLE.fontFamily}`;
        options.measure!.font = font;
        return wrapText(options.measure!, displayText, Math.max(40, maxWidth), letterSpacing);
      })()
    : displayText.split('\n');
  const lineHeight = fontSize * (style.lineHeight ?? 1.32);
  const totalHeight = (lines.length - 1) * lineHeight;
  const bubblePadX = (style.bubble?.paddingX ?? 36) * rs;
  const bubblePadY = (style.bubble?.paddingY ?? 18) * rs;
  let textWidth = 0;
  if (options.measure) {
    for (const line of lines) {
      textWidth = Math.max(
        textWidth,
        options.measure.measureText(getSubtitleDisplayText(line)).width
      );
    }
  }
  const halfH =
    totalHeight / 2 + fontSize / 2 + (style.bubble?.enabled ? bubblePadY : 0);
  // Same rest-position clamp as drawStyledText.
  const edgeMargin = 12 * rs;
  const staticY = ((100 - (style.yOffsetPercent ?? 10)) / 100) * options.height;
  const topLimit = edgeMargin + halfH;
  const bottomLimit = Math.max(
    topLimit,
    options.height - edgeMargin - halfH
  );
  const centerY = Math.min(Math.max(staticY, topLimit), bottomLimit);
  const rectWidth = style.bubble?.enabled
    ? Math.min(maxWidth, (textWidth || maxWidth) + bubblePadX * 2)
    : maxWidth;
  const centerX = ((style.xOffsetPercent ?? 50) / 100) * options.width;
  return {
    itemId: activeVoice.id,
    left: centerX - rectWidth / 2,
    top: centerY - halfH,
    width: rectWidth,
    height: halfH * 2,
  };
}
