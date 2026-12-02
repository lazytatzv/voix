// Voix AI Studio Engine
// 動画制作者のためのAIアシスタントサービス (脚本自動生成, 動画解析, リモートAIサーバー連携, キャラ口調変換)

import { Character, CharacterAvatar } from '../types';
import { normalizeExpressionTag } from '../utils/scriptParser';

export type AiAction = 'translate_en' | 'translate_ja' | 'zundamon' | 'metan' | 'reaction' | 'shorten';

export interface AiRequest {
  action: AiAction;
  text: string;
  apiKey?: string;
  provider?: 'gemini' | 'remote_ollama' | 'remote_openai' | 'local_persona';
  remoteEndpoint?: string;
  remoteModel?: string;
}

export interface ScriptLinePrompt {
  characterId: string;
  characterName: string;
  text: string;
  subtitleText?: string; // 画面字幕用（英単語は本来の英語スペル、textは音声合成エンジン用のカタカナ読み）
  expression?: string;
  /** Mid-speech expression changes from {{expr@t}} tags (seconds from line start). */
  expressionTimeline?: { time: number; expression: string }[];
  pauseAfter?: number; // 秒単位の間・ポーズ時間（タメ、ツッコミの余韻、テンポ演出）
  se?: string;
  seOffset?: number; // SEタイミング（秒）。0=発話冒頭、マイナス=発話直前、プラス=セリフ中盤〜オチ
  anim?: string;
  terminal?: {
    cmd: string;
    output?: string;
  };
}

export interface ExistingDialogueLine {
  speaker: string;
  text: string;
  subtitleText?: string;
  expression?: string;
  pauseAfter?: number;
}

export type AiProviderType = 'gemini' | 'remote_ollama' | 'remote_openai' | 'local_persona';

// ---------------------------------------------------------------------------
// Motion / styling proposal ("AI, make this line pop")
// ---------------------------------------------------------------------------

export interface MotionKeyframeProposal {
  time: number;
  x?: number;
  y?: number;
  scale?: number;
  rotation?: number;
}

export interface MotionStyleProposal {
  /** Character in/out preset (bounce/pop/slide/fade/shake/nod/none). */
  anim?: string;
  /** Expression to switch to (only for voice items). */
  expression?: string;
  /** Per-line subtitle tweaks applied over the character's subtitleStyle. */
  subtitleOverride?: Partial<{
    fontSize: number;
    textColor: string;
    yOffsetPercent: number;
    bubbleBorderColor: string;
  }>;
  /** Transform keyframes (times are relative to the item start, in seconds). */
  keyframes?: MotionKeyframeProposal[];
  /** One-line Japanese explanation of the intent. */
  notes?: string;
}

/** Deterministic fallback used when no API key is configured. */
export function proposeMotionLocally(input: {
  itemType: string;
  text?: string;
  duration: number;
}): MotionStyleProposal {
  const text = input.text ?? '';
  const excited = /[！!?？]{1,}|\?|わよ|だぜ|すご|やば|えっ/.test(text);
  const question = /[？?]/.test(text);
  const d = Math.max(0.5, Math.min(input.duration || 4, 12));
  if (excited) {
    return {
      anim: 'pop',
      expression: question ? 'shock' : 'smile',
      keyframes: [
        { time: 0, scale: 1, y: 0 },
        { time: Math.min(0.4, d / 3), scale: 1.14, y: -2 },
        { time: Math.min(0.8, d / 2), scale: 1, y: 0 },
      ],
      notes: '盛り上げたい行なので、飛び出すポップ動き+驚き顔にしました。',
    };
  }
  return {
    anim: 'nod',
    keyframes: [
      { time: 0, y: 0 },
      { time: Math.min(0.6, d / 2), y: -1.2 },
      { time: Math.min(1.2, d), y: 0 },
    ],
    notes: '落ち着いた説明行なので、うなずき程度の小さな動きにしました。',
  };
}

/**
 * Ask the AI to propose motion/styling for a single item (character move,
 * expression, subtitle tweaks). Returns a validated, conservative proposal.
 */
export async function proposeItemMotion(input: {
  itemType: 'voice' | 'text' | 'image' | 'shape';
  text?: string;
  subtitleText?: string;
  duration: number;
  characterName?: string;
  expressionNotes?: Record<string, string>;
  apiKey?: string;
}): Promise<MotionStyleProposal> {
  if (!input.apiKey?.trim()) return proposeMotionLocally(input);

  const notes = input.expressionNotes
    ? Object.entries(input.expressionNotes)
        .map(([k, v]) => `      ${k}: ${v}`)
        .join('\n')
    : '';

  const prompt = `あなたはゆっくり解説動画の演出家です。次の 1 アイテム（セリフ/テロップ）に、
派手すぎない自然な動きと装飾を提案してください。JSON のみを出力（説明文やコードフェンス禁止）。

# アイテム情報
- 種類: ${input.itemType}
- 長さ: ${input.duration.toFixed(1)} 秒
- 話者: ${input.characterName ?? 'なし'}
- テキスト: 「${(input.subtitleText || input.text || '').slice(0, 80)}」

# 表情の使い分け（このキャラの設定）
${notes || '      (なし: default/smile/shock/trouble/angry の常識的使い分け)'}

# 出力 JSON スキーマ
{
  "anim": "bounce|pop|slide|fade|shake|nod|none のどれか（なければ none）",
  "expression": "default|smile|shock|trouble|angry のどれか（voice のみ。テキスト内容から判断）",
  "subtitleOverride": {
    "fontSize": 30-64 の整数（省略可。通常は変更しない）,
    "textColor": "#rrggbb（省略可）",
    "yOffsetPercent": 0-30 の数値（省略可）,
    "bubbleBorderColor": "#rrggbb（話者色が既にあるので通常は変更しない）"
  },
  "keyframes": [
    {"time": 0, "x": -10〜10, "y": -10〜10, "scale": 0.8-1.3, "rotation": -15〜15}
  ],
  "notes": "意図を一行で日本語で"
}

# ルール
- keyframes は 2〜4 個。time は 0 からアイテム長の範囲。最後は必ず元の位置に戻す（x,y 0 / scale 1）
- 派手な動きは作品のノイズになる。盛り上げたい行だけ小さく動かす
- 動かす必要がないと判断したら keyframes を空配列にしてよい`;

  const models = ['gemini-2.5-flash', 'gemini-3.5-flash'];
  for (const model of models) {
    try {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${input.apiKey.trim()}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: { temperature: 0.4 },
          }),
        }
      );
      if (!res.ok) continue;
      const data = await res.json();
      const output: string = data.candidates?.[0]?.content?.parts?.[0]?.text ?? '';
      const match = output.match(/\{[\s\S]*\}/);
      if (!match) continue;
      const parsed = JSON.parse(match[0]) as MotionStyleProposal;
      const proposal: MotionStyleProposal = {};
      if (typeof parsed.anim === 'string' && /^[a-z-]+$/.test(parsed.anim)) proposal.anim = parsed.anim;
      if (typeof parsed.expression === 'string') proposal.expression = parsed.expression;
      if (parsed.subtitleOverride && typeof parsed.subtitleOverride === 'object') {
        const so: MotionStyleProposal['subtitleOverride'] = {};
        const src = parsed.subtitleOverride as Record<string, unknown>;
        const num = (v: unknown, lo: number, hi: number) => {
          const n = Number(v);
          return Number.isFinite(n) && n >= lo && n <= hi ? n : undefined;
        };
        const color = (v: unknown) =>
          typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v) ? v : undefined;
        so.fontSize = num(src.fontSize, 20, 72);
        so.yOffsetPercent = num(src.yOffsetPercent, 0, 30);
        so.textColor = color(src.textColor);
        so.bubbleBorderColor = color(src.bubbleBorderColor);
        if (Object.values(so).some((v) => v !== undefined)) proposal.subtitleOverride = so;
      }
      if (Array.isArray(parsed.keyframes)) {
        const keys = parsed.keyframes
          .filter((k) => k && Number.isFinite(Number(k.time)) && Number(k.time) >= 0)
          .slice(0, 8)
          .map((k, i) => ({
            id: `ai-kf-${i}`,
            time: Math.max(0, Number(k.time)),
            x: Number.isFinite(Number(k.x)) ? Number(k.x) : undefined,
            y: Number.isFinite(Number(k.y)) ? Number(k.y) : undefined,
            scale: Number.isFinite(Number(k.scale)) ? Math.max(0.5, Math.min(1.5, Number(k.scale))) : undefined,
            rotation: Number.isFinite(Number(k.rotation)) ? Math.max(-30, Math.min(30, Number(k.rotation))) : undefined,
          }));
        if (keys.length >= 2) proposal.keyframes = keys;
      }
      if (typeof parsed.notes === 'string') proposal.notes = parsed.notes.slice(0, 120);
      if (proposal.anim || proposal.keyframes || proposal.subtitleOverride || proposal.expression) {
        return proposal;
      }
    } catch (err) {
      console.warn(`proposeItemMotion: ${model} failed`, err);
    }
  }
  return proposeMotionLocally(input);
}

export interface GenerateFullScriptRequest {
  topic: string;
  characters: (Character | { id: string; name: string; avatar?: CharacterAvatar; ttsProviderId?: string })[];
  style?: 'gaming' | 'tech_review' | 'linux_tech' | 'comedy_banter' | 'shorts_hook' | 'general';
  lineCount?: number;
  autoLineCount?: boolean;
  provider?: AiProviderType;
  apiKey?: string;
  remoteEndpoint?: string; // e.g. http://192.168.1.100:11434
  remoteModel?: string;    // e.g. qwen2.5:latest, llama3
  videoKeyframes?: string[]; // base64 JPEG keyframes for multimodal video understanding!
  mode?: 'new' | 'brush_up'; // 新規生成か、既存セリフのブラッシュアップ推敲か
  existingDialogue?: ExistingDialogueLine[]; // タイムライン上の既存セリフ
}

/**
 * キャラクターごとの口調変換ルールエンジン
 */
export function formatSpeechWithPersona(characterName: string, text: string): string {
  const name = characterName.toLowerCase();

  // 1. ずんだもん (〜のだ、〜なのだ、ボク)
  if (name.includes('ずんだ') || name.includes('zundamon')) {
    let res = text.replace(/私|わたくし|あたし/g, 'ボク');
    res = res.replace(/ですわ|でございます|わね|かしら/g, 'なのだ');
    res = res.replace(/でした([！!。.]|$)/g, 'だったのだ$1');
    res = res.replace(/ました([！!。.]|$)/g, 'たのだ$1');
    res = res.replace(/ですよ|ですね/g, 'のだ');
    res = res.replace(/するよ([！!。.]|$)/g, 'するのだ$1');
    res = res.replace(/だよ([！!。.]|$)/g, 'なのだ$1');
    res = res.replace(/るよ([！!。.]|$)/g, 'るのだ$1');
    res = res.replace(/たよ([！!。.]|$)/g, 'たのだ$1');
    res = res.replace(/です([！!。.]|$)/g, 'なのだ$1');
    res = res.replace(/ます([！!。.]|$)/g, 'るのだ$1');
    res = res.replace(/(?<!の)だ([！!。.]|$)/g, 'なのだ$1');
    if (!res.includes('のだ')) {
      res = res.replace(/[!！。.]*$/, '') + 'なのだ！';
    }
    return res;
  }

  // 2. 四国めたん (お嬢様口調: 〜ですわ、〜ますわ、〜かしら、わたくし)
  if (name.includes('めたん') || name.includes('metan')) {
    let res = text.replace(/ボク|オレ|私/g, 'わたくし');
    res = res.replace(/なのだ|のだ/g, 'ですわ');
    res = res.replace(/るのだ/g, 'ますわ');
    res = res.replace(/たのだ/g, 'ましたわ');
    res = res.replace(/ますよ/g, 'ますわ');
    res = res.replace(/ですよ/g, 'ですわ');
    res = res.replace(/ですね/g, 'ですわね');
    res = res.replace(/([？?])ですわ/g, '$1かしら');
    res = res.replace(/[！!。.]*$/, '');
    if (!res.endsWith('わ') && !res.endsWith('かしら') && !res.endsWith('ね') && !res.endsWith('よ')) {
      res += 'ですわ！';
    } else {
      res += '！';
    }
    return res;
  }

  // 3. 春日部つむぎ (埼玉ギャル: 〜っす、あーし、〜じゃん)
  if (name.includes('つむぎ') || name.includes('tsumugi')) {
    let res = text.replace(/ボク|わたくし|私/g, 'あーし');
    res = res.replace(/なのだ|のだ/g, 'っす');
    res = res.replace(/です/g, 'っす');
    res = res.replace(/ます/g, 'るっす');
    if (!res.includes('っす') && !res.includes('じゃん')) {
      res = res.replace(/[!！。.]*$/, '') + 'っす！';
    }
    return res;
  }

  // 4. 波音リツ (ツンデレ歌姫: 〜よ、〜でしょ、あたし)
  if (name.includes('リツ') || name.includes('ritsu')) {
    let res = text.replace(/ボク|わたくし/g, 'あたし');
    res = res.replace(/なのだ|のだ/g, 'よ');
    res = res.replace(/ですわ/g, 'よ');
    if (!res.includes('よ') && !res.includes('でしょ')) {
      res = res.replace(/[!！。.]*$/, '') + 'よ！';
    }
    return res;
  }

  // 5. 博麗霊夢 (巫女・ツッコミ: 〜よ、〜わね、私)
  if (name.includes('霊夢') || name.includes('reimu')) {
    let res = text.replace(/ボク|わたくし|あーし|オレ/g, '私');
    res = res.replace(/なのだ|のだ/g, 'よ');
    res = res.replace(/ですわ|でございます/g, 'よ');
    res = res.replace(/です([！!。.]|$)/g, 'よ$1');
    res = res.replace(/ます([！!。.]|$)/g, 'るわ$1');
    if (!res.includes('よ') && !res.includes('わ')) {
      res = res.replace(/[!！。.]*$/, '') + 'よ！';
    }
    return res;
  }

  // 6. 霧雨魔理沙 (魔法使い・相方: 〜だぜ、〜だな、〜のか？)
  if (name.includes('魔理沙') || name.includes('marisa')) {
    let res = text.replace(/ボク|わたくし|あーし/g, '私');
    res = res.replace(/なのだ|のだ|ですわ/g, 'だぜ');
    res = res.replace(/です([！!。.]|$)/g, 'だぜ$1');
    res = res.replace(/ます([！!。.]|$)/g, 'るぜ$1');
    res = res.replace(/ですか([！!？?。.]|$)/g, 'のか$1');
    if (!res.includes('ぜ') && !res.includes('な')) {
      res = res.replace(/[!！。.]*$/, '') + 'だぜ！';
    }
    return res;
  }

  return text;
}

/**
 * セリフ内容からキャラクターの感情表情を推論
 */
export function inferExpressionFromText(text: string): 'default' | 'smile' | 'shock' | 'trouble' | 'angry' {
  if (/うわ|危な|ヤバ|えっ|マジ|ぎゃあ|ひぇ|ひい|何これ|！？|!?/.test(text)) {
    return 'shock';
  }
  if (/勝利|神|任せる|やった|嬉しい|最高|楽しい|ふふ|にゃ|笑顔|ナイス|感謝/.test(text)) {
    return 'smile';
  }
  if (/困っ|気をつけて|油断|まずい|どうしよう|難しい|苦手|無理|ピンチ/.test(text)) {
    return 'trouble';
  }
  if (/怒|許さ|何で|バカ|ちょっと|おい|ふざけ|もう|おこ/.test(text)) {
    return 'angry';
  }
  return 'default';
}

export async function processAiAction(req: AiRequest): Promise<string> {
  const { action, text, apiKey } = req;
  if (!text.trim()) return '';

  if (apiKey?.trim()) {
    try {
      return await callGeminiApi(action, text, apiKey.trim());
    } catch (err) {
      console.warn('Gemini API call failed, falling back to local persona engine:', err);
    }
  }

  return processLocalAi(action, text);
}

function processLocalAi(action: AiAction, text: string): string {
  switch (action) {
    case 'zundamon':
      return formatSpeechWithPersona('ずんだもん', text);
    case 'metan':
      return formatSpeechWithPersona('四国めたん', text);
    case 'translate_en':
      return `Welcome! ${text}`;
    case 'translate_ja':
      return `こんにちは！ ${text}`;
    case 'reaction':
      return `えっ、本当に！？ ${text}`;
    case 'shorten':
      return text.length > 20 ? text.slice(0, 18) + '...' : text;
  }
}

async function callGeminiApi(action: AiAction, text: string, apiKey: string): Promise<string> {
  let prompt = '';
  switch (action) {
    case 'translate_en':
      prompt = `Translate into natural conversational English for YouTube: "${text}". Only return translation.`;
      break;
    case 'translate_ja':
      prompt = `以下の文章を動画の字幕用に自然な日本語に翻訳・清書してください: "${text}"。日本語のセリフのみを出力してください。`;
      break;
    case 'zundamon':
      prompt = `以下の文章をずんだもんの口調（語尾は「〜なのだ」「〜のだ」、一人称は「ボク」）の自然な日本語に書き換えてください。日本語セリフのみ出力してください: "${text}"`;
      break;
    case 'metan':
      prompt = `以下の文章を四国めたんの口調（語尾は「〜ですわ」「〜かしら」「〜わね」、一人称は「わたくし」）の自然なお嬢様日本語に書き換えてください。日本語セリフのみ出力してください: "${text}"`;
      break;
    case 'reaction':
      prompt = `以下の内容に対する短いYouTube動画リアクションセリフ（驚きやツッコミ）を1行のみ自然な日本語で生成してください: "${text}"`;
      break;
    case 'shorten':
      prompt = `以下のセリフを動画の字幕テロップ用に短く要約した自然な日本語にしてください: "${text}"`;
      break;
  }

  const models = ['gemini-3.5-flash', 'gemini-2.5-flash'];
  let lastErr: any = null;
  for (const m of models) {
    try {
      const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent?key=${apiKey}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] }),
      });
      if (res.ok) {
        const data = await res.json();
        const output = data.candidates?.[0]?.content?.parts?.[0]?.text;
        return output ? output.trim().replace(/^["']|["']$/g, '') : text;
      }
    } catch (e) {
      lastErr = e;
    }
  }
  if (lastErr) throw lastErr;
  return text;
}

/**
 * キャラクターの利用可能な表情リストから最適な表情キーを解決・正規化する
 */
export function normalizeExpressionForChar(
  rawExpr: string,
  character?: Character | { id: string; name: string; avatar?: CharacterAvatar }
): string {
  if (!rawExpr || rawExpr === 'default') return 'default';
  const clean = String(rawExpr).trim().toLowerCase();

  const charExpressions =
    character && 'avatar' in character && character.avatar?.expressions
      ? Object.keys(character.avatar.expressions)
      : [];

  // 1. キャラクターの表情リストに完全一致
  if (charExpressions.includes(clean)) {
    return clean;
  }

  // 2. 標準タグ正規化 (例: '笑顔' -> 'smile', 'happy' -> 'smile', 'surprised' -> 'shock')
  const normalized = normalizeExpressionTag(clean);
  if (charExpressions.includes(normalized)) {
    return normalized;
  }

  // 3. 感情シノニム辞書による高精度マッピング
  const synonymMap: Record<string, string[]> = {
    smile: ['happy', 'laugh', 'joy', 'fun', 'pleased', '笑顔', 'にっこり', 'わらい', '笑', '喜', 'ドヤ', 'smug'],
    shock: ['surprised', 'surprise', 'astonished', 'stunned', 'panic', '驚き', 'ショック', 'びっくり', '驚', 'パニック'],
    trouble: ['worried', 'sweat', 'anxious', 'confused', 'sad', '困り', 'あせ', '汗', '困', '不安', '苦笑い'],
    angry: ['mad', 'furious', 'rage', 'annoyed', '怒り', 'いかり', 'おこ', '怒', '不満'],
    thoughtful: ['thinking', 'curious', 'wondering', '考え', '思案', '真剣'],
  };

  for (const [targetKey, syns] of Object.entries(synonymMap)) {
    if (clean === targetKey || syns.includes(clean)) {
      if (charExpressions.includes(targetKey)) return targetKey;
      for (const syn of syns) {
        if (charExpressions.includes(syn)) return syn;
      }
      return targetKey;
    }
  }

  // キャラクターに表情が登録されている場合、一致しなければnormalizedまたはdefault
  if (charExpressions.length > 0) {
    if (charExpressions.includes(normalized)) return normalized;
    return 'default';
  }

  return normalized || 'default';
}

/**
 * トピックまたは動画キーフレームから動画全体の掛け合い台本を一括自動生成する
 */
export async function generateFullScript(req: GenerateFullScriptRequest): Promise<ScriptLinePrompt[]> {
  const {
    topic,
    characters,
    style = 'general',
    lineCount = 6,
    autoLineCount = true,
    provider = 'gemini',
    apiKey,
    remoteEndpoint,
    remoteModel,
    videoKeyframes = [],
    mode = 'new',
    existingDialogue = [],
  } = req;

  if (!characters.length) return [];
  const char1 = characters[0];
  const char2 = characters.length > 1 ? characters[1] : characters[0];

  const charProfiles = characters.map((c) => {
    let persona = '自然な話し言葉。';
    if (c.name.includes('ずんだ')) persona = '一人称「ボク」、語尾は「〜なのだ」「〜のだ」。元気でマスコット的。';
    else if (c.name.includes('めたん')) persona = '一人称「わたくし」、語尾は「〜ですわ」「〜かしら」「〜わね」。良家のお嬢様でツッコミ役。';
    else if (c.name.includes('つむぎ')) persona = '一人称「あーし」、語尾は「〜っす」「〜じゃん」。埼玉ギャル。';
    else if (c.name.includes('霊夢') || c.name.toLowerCase().includes('reimu')) persona = '一人称「私」、語尾は「〜よ」「〜わね」「〜でしょ」。常識人・ツッコミ役。';
    else if (c.name.includes('魔理沙') || c.name.toLowerCase().includes('marisa')) persona = '一人称「私」、語尾は「〜ぜ」「〜だな」「〜なのか？」。活発で探究心旺盛。';
    else if (c.name.includes('Maker') || c.name.includes('つくよみ')) persona = '一人称「私」、礼儀正しく落ち着いた知的な口調。ものづくり・技術解説が好き。';

    // Character-authored notes (characters/profiles.yaml -> project YAML)
    // override the name-based heuristics.
    const charObj = c as Character & { speechStyle?: string; expressionNotes?: Record<string, string> };
    if (charObj.speechStyle && charObj.speechStyle.trim()) persona = charObj.speechStyle.trim();

    const providerTag = charObj.ttsProviderId ? ` [音声合成: ${charObj.ttsProviderId.toUpperCase()}]` : '';
    const exprKeys =
      charObj.avatar?.expressions && Object.keys(charObj.avatar.expressions).length > 0
        ? ['default', ...Object.keys(charObj.avatar.expressions)]
        : ['default', 'smile', 'shock', 'trouble', 'angry'];
    const exprListStr = Array.from(new Set(exprKeys)).join(', ');

    // Per-expression usage notes help the model pick the right face per line.
    let exprGuide = '';
    if (charObj.expressionNotes && typeof charObj.expressionNotes === 'object') {
      const notes = Object.entries(charObj.expressionNotes)
        .filter(([k, v]) => k && typeof v === 'string' && v.trim())
        .map(([k, v]) => `    ${k}: ${v.trim()}`)
        .join('\n');
      if (notes) exprGuide = `\n  表情の使い分け:\n${notes}`;
    }

    return `- ${c.name}${providerTag}: ${persona}\n  使用可能な表情 (expression): [${exprListStr}]${exprGuide}`;
  }).join('\n\n');

  const hasVideoVision = videoKeyframes.length > 0;
  const isBrushUp = mode === 'brush_up' && existingDialogue.length > 0;

  const lineCountInstruction = autoLineCount
    ? `【クリップ数（セリフ行数）の自動決定】
動画の映像展開、見どころ、オチに合わせて、最もテンポ良く綺麗にまとまる最適なクリップ数（目安: 4〜12行程度、必要に応じて過不足なく）をAI自身が判断して生成してください。`
    : `【セリフ行数】
指定されたセリフ行数（${lineCount}行）で台本を作成してください。`;

  const brushUpSection = isBrushUp
    ? `【既存セリフのブラッシュアップ（推敲・改善モード）】
現在タイムライン上には以下のセリフ（全${existingDialogue.length}行）が既に配置されています:
${existingDialogue.map((d, i) => `${i + 1}. ${d.speaker}: ${d.subtitleText || d.text}${d.expression ? ` [表情: ${d.expression}]` : ''}`).join('\n')}

上記の既存の会話の流れ・展開を踏まえた上で、動画の実際の映像内容（画面内の文字・UI・操作）やキャラクターの個性をより活かし、
掛け合いの面白さ、テンポ感、間のとり方、表情指定、英語のカタカナ読み分けなどを大幅にブラッシュアップ（改善・推敲）した完成版台本を出力してください。
${topic ? `ユーザーからの推敲・改善指示: ${topic}` : ''}`
    : '';

  let baseInstructions = '';
  if (hasVideoVision) {
    baseInstructions += `添付された画像（全${videoKeyframes.length}枚）は、ユーザーが編集中の動画から時系列順に抽出したスクリーンショット（キーフレーム）です。
【映像の詳細観察とセリフの完全同期（最重要規則）】
1. 画面に実際に映っている具体的な要素（アプリ名・ウィンドウタイトル・UIボタン・アイコン・ターミナル・ログ文字列・キャラクターや敵・マップ・ツールバー・行われている操作やハプニング・数値など）を精密に読み取ってください。
2. キャラクター達が「いま画面に何が映っているか」「何が起きているか」をその場で見てリアクションするリアルな実況・解説・掛け合いを作成してください。
3. 【厳禁事項】
画面を無視した適当な雑談、汎用的な定型文、画面に存在しない架空の話題（勝手なゲーム実況や勝手なプログラミング等）を捏造することは厳禁です。必ず画面内の実在するUIや出来事に言及してください。
${lineCountInstruction}
${topic ? `ユーザーからの追加指示: ${topic}` : ''}`;
  } else {
    baseInstructions += `以下のトピックに基づいて、キャラクター達が定型句にとらわない、自由で生き生きとした掛け合いを行う完全オリジナルの台本を作成してください。
トピック: ${topic || '動画実況'}
${lineCountInstruction}
※すべてのセリフ（text）は必ず自然でテンポの良い日本語で生成してください。`;
  }

  if (isBrushUp) {
    baseInstructions += `\n\n${brushUpSection}`;
  }

  const systemPrompt = `あなたはYouTubeやニコニコ動画で大人気の動画を演出する、クリエイティブな動画監督AIです。

【最重要・演出指針】
1. 固定テンプレート・定型文の完全禁止:
   「今回は話題の〇〇を本気でプレイしていくよ」「油断すると即ゲームオーバーですよ」「神技プレイを目に焼き付けるといいよ」等の、ありきたりな定型文・テンプレートは絶対に使わないでください。
   AIならではの柔軟な発想で、映像の状況やハプニングに即座に反応する生き生きとした会話を組み立ててください。
2. キャラクターの個性（ペルソナ）:
   各キャラクターの口調・一人称・性格を自然にセリフに反映してください（例: ずんだもんは「ボク」「〜なのだ」「〜のだ」、四国めたんは上品なお嬢様ツッコミ「わたくし」「〜ですわ」「〜かしら」等）。
3. 英語・アルファベット略語のカタカナ読みと字幕分離（最重要）:
   VOICEVOXやCOEIROINKなどの日本語音声合成エンジンは、英単語やアルファベット略語を英語スペルのまま入力すると正しく発音できません。
   そのため、必ず以下のように「読み上げ用テキスト（text）」と「画面表示用字幕（subtitleText）」を分けて出力してください:
   - "text": 音声合成エンジンが滑らかに日本語発音できるように、英単語やアルファベット部分を自然なカタカナ読みに置き換えたセリフ（例: 画面に「Sound Recorder」とあれば「サウンドレコーダーが起動したのだ！」、「Start」とあれば「スタートを押すのだ！」）
   - "subtitleText": 画面上の字幕テロップとして美しく表示するためのテキスト。英単語は元のきれいな英語スペルのまま残す（例: 「Sound Recorderが起動したのだ！」、「Startを押すのだ！」）
   ※ 英単語やアルファベットを含まない純粋な日本語文の場合は、"subtitleText" は "text" と同一にするか省略可能です。
4. 表情の自動演出（expression）:
   各キャラクターのセリフの感情（喜び、驚き、困惑、怒り、真剣、ドヤ顔、焦りなど）やリアクションに合わせて、下記「登場キャラクター設定」に記載された「使用可能な表情 (expression)」の中から、最も相応しい表情IDをセリフごとに必ず厳選してください。
5. 間のとり方・テンポ演出（pauseAfter）:
   掛け合いのテンポ感や面白さを最大化するために、セリフ発話後の「間（秒数）」を "pauseAfter" として指定してください。
   - 畳み掛けるようなツッコミ・速いテンポ: 0.1 〜 0.3 秒
   - 通常の自然な会話の間: 0.4 〜 0.6 秒
   - 驚き・困惑・ツッコミ待ち・落ち・タメ・画面の展開待ち: 0.8 〜 1.5 秒
6. 効果音（SE）の配置と自由なタイミング演出（se, seOffset）:
   - 効果音は無理に全セリフにつける必要はありません。驚き・ツッコミ・ボケ・オチ・場面展開など重要な瞬間に厳選してください。
   - 【最重要】SEを鳴らすタイミング（seOffset: 秒数）は、喋りだす瞬間（0秒）に固定する必要はありません:
     * 発話前のタメ・驚きの合図（セリフ開始の直前）: seOffset: -0.25 〜 -0.1
     * オチ・ツッコミ・画面操作の完了時（セリフ中盤〜発話後）: seOffset: 0.5 〜 1.2
     * 発話冒頭に合わせる場合: seOffset: 0
7. すべて自然な日本語:
   生成するセリフ（text）は、100%必ずすべて自然で魅力的な日本語で出力してください。

${baseInstructions}
動画スタイル・演出: 動画の映像内容、テンポ、画面の雰囲気に合わせてAIが最も面白く自然な構成・スタイルを自動判断してください。

登場キャラクター設定と利用可能な表情:
${charProfiles}

【出力形式】
必ず以下のJSON形式のみを出力してください（Markdownコードブロック可）:
[
  {
    "speaker": "${char1.name}",
    "text": "画面の状況に驚いたりリアクションするセリフ（英単語はカタカナ読み）なのだ！",
    "subtitleText": "画面の状況に驚いたりリアクションするセリフ（英単語はEnglish表記）なのだ！",
    "expression": "shock",
    "pauseAfter": 0.8,
    "se": "pop",
    "seOffset": -0.15,
    "anim": "bounce"
  },
  {
    "speaker": "${char2.name}",
    "text": "画面の具体的なUIや操作内容を解説・ツッコミするセリフですわ。",
    "subtitleText": "画面の具体的なUIや操作内容を解説・ツッコミするセリフですわ。",
    "expression": "smile",
    "pauseAfter": 0.4,
    "se": "chime",
    "seOffset": 0.6
  }
]
※ text: 音声合成エンジン用のセリフ（英単語やアルファベットは正しく発音できるカタカナ読みに変換）
※ subtitleText: 画面表示用の字幕（英単語は本来の英語スペル表記を維持）
※ expression: キャラクターごとの使用可能な表情リストからセリフの感情・文脈に合わせて厳選
※ pauseAfter: 発話後の間合いの秒数（0.1〜1.5秒程度。テンポ感やタメに合わせて演出）
※ se (任意): "pop", "chime", "click", "punch", "error", "success", "laser", "kira", "question"
※ seOffset (任意): SEを鳴らすタイミング（秒）。0=発話冒頭、マイナス=発話直前、プラス=セリフ中盤〜発話後
※ anim (任意): "bounce", "pop", "shake", "nod"
※ 重ねて警告: 定型文は避け、映像の実際の出来事に合わせたオリジナルの日本語セリフを出力してください。`;

  // 1. Google Gemini 3.x / 2.5 Flash (マルチモーダル動画認識対応)
  if ((provider === 'gemini' || !remoteEndpoint) && apiKey?.trim()) {
    try {
      const parts: any[] = [{ text: systemPrompt }];

      // キーフレーム画像をGeminiに渡して動画を視覚理解させる
      if (hasVideoVision) {
        parts.push({
          text: `【提供された動画の時系列フレーム（全${videoKeyframes.length}コマ）】\n以下の画像を1コマ目から順番に深く観察し、画面に何が映っているか（アプリ名・ウィンドウタイトル・文字・UIボタン・行われている操作やハプニング・画面の変化）を具体的に読み取ってください。`,
        });
        videoKeyframes.forEach((kf, index) => {
          const cleanB64 = kf.replace(/^data:image\/\w+;base64,/, '');
          parts.push({
            text: `--- コマ ${index + 1} / ${videoKeyframes.length} ---`,
          });
          parts.push({
            inlineData: {
              mimeType: 'image/jpeg',
              data: cleanB64,
            },
          });
        });
        parts.push({
          text: `【最重要指令】上記の各コマの実際の映像内容（画面内の文字・アプリ・操作・起きた変化）に直接言及し、キャラクター達が画面の実際の出来事にリアクションしている台本をJSON形式で出力してください。画面にない架空の話題・無関係な雑談・定型文は厳禁です。`,
        });
      }

      const candidateModels = ['gemini-2.5-flash', 'gemini-3.5-flash'];
      let lastError: Error | null = null;

      for (const model of candidateModels) {
        try {
          const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey.trim()}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ contents: [{ parts }] }),
          });

          if (res.ok) {
            const data = await res.json();
            const rawJsonText = data.candidates?.[0]?.content?.parts?.[0]?.text || '';
            const parsed = parseScriptJson(rawJsonText, characters, char1, true);
            if (parsed.length > 0) return parsed;
          } else {
            const errData = await res.json().catch(() => ({}));
            const errMsg = errData.error?.message || `HTTP ${res.status}`;
            lastError = new Error(`Gemini (${model}): ${errMsg}`);
          }
        } catch (e: any) {
          lastError = e;
        }
      }

      if (lastError && provider === 'gemini') {
        throw lastError;
      }
    } catch (e) {
      console.warn('Gemini multimodal call failed:', e);
      if (provider === 'gemini') {
        throw e;
      }
    }
  }

  // 2. リモートPC / 自宅サーバーの Ollama 連携 (手元の重さ・充電消費をゼロに)
  if (provider === 'remote_ollama' && remoteEndpoint?.trim()) {
    try {
      const endpoint = remoteEndpoint.replace(/\/+$/, '') + '/api/generate';
      const model = remoteModel?.trim() || 'qwen2.5:latest';
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model,
          prompt: systemPrompt,
          stream: false,
          format: 'json',
        }),
      });

      if (res.ok) {
        const data = await res.json();
        const parsed = parseScriptJson(data.response || '', characters, char1, true);
        if (parsed.length > 0) return parsed;
      }
    } catch (e) {
      console.warn('Remote Ollama call failed:', e);
      throw e;
    }
  }

  // 3. リモートPC / OpenAI互換エンドポイント (vLLM, LocalAI, LMStudio等)
  if (provider === 'remote_openai' && remoteEndpoint?.trim()) {
    try {
      const endpoint = remoteEndpoint.replace(/\/+$/, '') + '/chat/completions';
      const model = remoteModel?.trim() || 'default';
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(apiKey?.trim() ? { Authorization: `Bearer ${apiKey.trim()}` } : {}),
        },
        body: JSON.stringify({
          model,
          messages: [{ role: 'user', content: systemPrompt }],
        }),
      });

      if (res.ok) {
        const data = await res.json();
        const content = data.choices?.[0]?.message?.content || '';
        const parsed = parseScriptJson(content, characters, char1, true);
        if (parsed.length > 0) return parsed;
      }
    } catch (e) {
      console.warn('Remote OpenAI-compatible call failed:', e);
      throw e;
    }
  }

  // 4. オフライン・スマート動的生成 (オフライン指定時のみ)
  return generateDynamicScript(topic, characters, style, lineCount);
}

function parseScriptJson(
  rawText: string,
  characters: (Character | { id: string; name: string; avatar?: CharacterAvatar })[],
  defaultChar: Character | { id: string; name: string },
  isAiGenerated: boolean = false
): ScriptLinePrompt[] {
  const jsonMatch = rawText.match(/\[[\s\S]*\]/);
  if (!jsonMatch) return [];

  try {
    const list = JSON.parse(jsonMatch[0]) as {
      speaker: string;
      text: string;
      subtitleText?: string;
      subtitle?: string;
      expression?: string;
      pauseAfter?: number;
      pause?: number;
      gap?: number;
      se?: string;
      seOffset?: number;
      se_offset?: number;
      anim?: string;
      cmd?: string;
      output?: string;
      terminal?: { cmd: string; output?: string };
    }[];

    return list.map((item) => {
      const matchedChar =
        characters.find((c) => c.name.includes(item.speaker) || item.speaker.includes(c.name)) || defaultChar;
      const cleanText = (item.text || '').trim().replace(/^["']|["']$/g, '');
      const formatted = isAiGenerated ? cleanText : formatSpeechWithPersona(matchedChar.name, cleanText);

      const rawSub = item.subtitleText ?? item.subtitle;
      const subtitleText = rawSub ? String(rawSub).trim().replace(/^["']|["']$/g, '') : undefined;

      // AI選定の表情またはテキスト感情からの推論、およびキャラクターの保持表情への正規化
      const rawExpr = item.expression ? String(item.expression).trim() : '';
      const expr = rawExpr
        ? normalizeExpressionForChar(rawExpr, matchedChar)
        : normalizeExpressionForChar(inferExpressionFromText(formatted), matchedChar);

      // 間のとり方 (pauseAfter)
      let pauseAfter: number | undefined = undefined;
      const rawPause = item.pauseAfter ?? item.pause ?? item.gap;
      if (typeof rawPause === 'number' && !isNaN(rawPause)) {
        pauseAfter = Math.max(0.05, Math.min(3.0, Number(rawPause.toFixed(2))));
      }

      // SEタイミング (seOffset)
      let seOffset: number | undefined = undefined;
      const rawSeOffset = item.seOffset ?? item.se_offset;
      if (typeof rawSeOffset === 'number' && !isNaN(rawSeOffset)) {
        seOffset = Math.max(-2.0, Math.min(5.0, Number(rawSeOffset.toFixed(2))));
      }

      let terminal: { cmd: string; output?: string } | undefined = undefined;
      if (item.terminal?.cmd) {
        terminal = item.terminal;
      } else if (item.cmd) {
        terminal = { cmd: item.cmd, output: item.output };
      }

      return {
        characterId: matchedChar.id,
        characterName: matchedChar.name,
        text: formatted,
        subtitleText,
        expression: expr,
        pauseAfter,
        se: item.se ? String(item.se).trim() : undefined,
        seOffset,
        anim: item.anim ? String(item.anim).trim() : undefined,
        terminal,
      };
    });
  } catch {
    return [];
  }
}

function generateDynamicScript(
  topic: string,
  characters: (Character | { id: string; name: string; avatar?: CharacterAvatar })[],
  style: string = 'general',
  count: number = 6
): ScriptLinePrompt[] {
  const c1 = characters[0];
  const c2 = characters.length > 1 ? characters[1] : characters[0];
  const cleanTopic = topic.trim() || '注目の最新テーマ';

  interface DynamicTemplate {
    speakerIsFirst: boolean;
    baseText: string;
    pauseAfter?: number;
    se?: string;
    anim?: string;
    terminal?: { cmd: string; output?: string };
  }

  let templates: DynamicTemplate[] = [];

  if (style === 'linux_tech' || style === 'tech_review') {
    templates = [
      {
        speakerIsFirst: true,
        baseText: `今回はArch Linuxで絶対に導入すべき神ツール「${cleanTopic}」を紹介するよ！`,
        se: 'pop',
        anim: 'bounce',
      },
      {
        speakerIsFirst: false,
        baseText: `エンジニアやLinux使いの間でとても話題になっていますね。`,
        anim: 'nod',
      },
      {
        speakerIsFirst: true,
        baseText: `まずはターミナルからサクッとインストールしてみるよ！`,
        se: 'click',
        terminal: {
          cmd: `sudo pacman -S --needed ${cleanTopic.toLowerCase().replace(/\s+/g, '-')}`,
          output: 'resolving dependencies...\nlooking for conflicting packages...\nPackages (1) done.\n:: Proceed with installation? [Y/n] Y',
        },
      },
      {
        speakerIsFirst: false,
        baseText: `爆速で完了しましたわね。設定はYAMLですべてカスタマイズ可能ですわ。`,
        se: 'chime',
      },
      {
        speakerIsFirst: true,
        baseText: `実行してみると超カッコいいのだ！作業効率が10倍に跳ね上がるよ！`,
        se: 'success',
        anim: 'bounce',
        terminal: {
          cmd: `${cleanTopic.toLowerCase().replace(/\s+/g, '-')} --version`,
          output: 'v2.8.4 [linux-x86_64 release]\nAll checks passed in 12ms.',
        },
      },
      {
        speakerIsFirst: false,
        baseText: `これは常用確定ですわね。詳細は概要欄のドキュメントをご覧ください。`,
        se: 'kira',
      },
    ];
  } else if (style === 'gaming') {
    templates = [
      { speakerIsFirst: true, baseText: `今回は話題の${cleanTopic}を本気でプレイしていくよ！`, se: 'pop', anim: 'bounce' },
      { speakerIsFirst: false, baseText: `楽しみですね。油断すると即ゲームオーバーですよ？` },
      { speakerIsFirst: true, baseText: `任せて！ボクの神技プレイを目に焼き付けるといいよ！`, anim: 'bounce' },
      { speakerIsFirst: false, baseText: `あ、前方に巨大な敵が出現しました！逃げてください！`, se: 'laser' },
      { speakerIsFirst: true, baseText: `うわあぁー！危ない！ギリギリ紙一重でセーフだったよ！`, se: 'punch', anim: 'shake' },
      { speakerIsFirst: false, baseText: `素晴らしい回避でした！このまま勝利を掴み取りましょう！`, se: 'chime' },
      { speakerIsFirst: true, baseText: `やったー完全勝利！みんな高評価と登録よろしくね！`, se: 'success', anim: 'bounce' },
      { speakerIsFirst: false, baseText: `最後までご視聴いただき本当にありがとうございました。`, se: 'kira' },
    ];
  } else if (style === 'shorts_hook') {
    templates = [
      { speakerIsFirst: true, baseText: `これ知ってた！？${cleanTopic}の超ヤバい裏技を教えちゃうよ！`, se: 'pop', anim: 'bounce' },
      { speakerIsFirst: false, baseText: `実はこれ、9割以上の人がまだ知らない隠し仕様なんです。` },
      { speakerIsFirst: true, baseText: `設定をひとつ変えるだけで劇的に変わるんだよ！`, se: 'chime' },
      { speakerIsFirst: false, baseText: `後で見返せるように今すぐ保存しておいてくださいね。`, se: 'kira' },
    ];
  } else {
    templates = [
      { speakerIsFirst: true, baseText: `大変！${cleanTopic}について重大な事実に気づいちゃったよ！`, se: 'pop', anim: 'bounce' },
      { speakerIsFirst: false, baseText: `一体何ですか？くだらないことじゃないといいですけど。` },
      { speakerIsFirst: true, baseText: `なんと、${cleanTopic}は全人類が知るべき最高のコンテンツだったんだよ！`, se: 'chime' },
      { speakerIsFirst: false, baseText: `……当たり前すぎてリアクションに困ります。`, se: 'question', anim: 'nod' },
      { speakerIsFirst: true, baseText: `えっ！？知ってたの！？ボクだけ知らなかったのか…！`, se: 'punch', anim: 'shake' },
      { speakerIsFirst: false, baseText: `まったく、相変わらずお調子者ですね。`, se: 'kira' },
    ];
  }

  const selected = templates.slice(0, Math.max(2, count));

  return selected.map((tpl, idx) => {
    const char = tpl.speakerIsFirst ? c1 : c2;
    const textWithPersona = formatSpeechWithPersona(char.name, tpl.baseText);
    const expr = normalizeExpressionForChar(inferExpressionFromText(textWithPersona), char);
    const pauseAfter = tpl.pauseAfter ?? (idx % 2 === 0 ? 0.35 : 0.65);

    return {
      characterId: char.id,
      characterName: char.name,
      text: textWithPersona,
      expression: expr,
      pauseAfter,
      se: tpl.se,
      anim: tpl.anim,
      terminal: tpl.terminal,
    };
  });
}
