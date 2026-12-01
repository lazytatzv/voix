import { describe, expect, it } from 'vitest';
import { itemsFromYamlText, itemsToYamlSnippet } from '../projectYaml';
import { validateScriptYaml } from '../scriptParser';
import { Character, TextItem, VoiceItem } from '../../types';

const textItem: TextItem = {
  id: 'text_1',
  type: 'text',
  layer: 4,
  startTime: 2,
  duration: 3.5,
  name: 'caption',
  text: '傘の直径は最大40cm',
  xPercent: 50,
  yPercent: 82,
  widthPercent: 90,
  style: { font: 'sans-serif' } as unknown as TextItem['style'],
  keyframes: [{ id: 'k1', time: 0, scale: 1, easing: 'ease-in-out' }],
} as TextItem;

const voiceItem: VoiceItem = {
  id: 'voice_1',
  type: 'voice',
  layer: 2,
  startTime: 0,
  duration: 4,
  name: 'zundamon: ミズクラゲ',
  characterId: 'zundamon',
  text: 'ミズクラゲは刺胞動物なのだ',
  expression: 'default',
  expressionTimeline: [{ time: 1.5, expression: 'shock' }],
  speedScale: 1,
  pitchScale: 0,
  audioBlobUrl: 'blob:volatile',
  isSynthesizing: false,
} as unknown as VoiceItem;

const characters: Character[] = [
  {
    id: 'zundamon',
    name: 'ずんだもん',
    ttsProviderId: 'voicevox',
    speakerId: 3,
    avatar: { idle: '/characters/zundamon.png' },
    subtitleStyle: {} as Character['subtitleStyle'],
    position: 'left',
  },
];

describe('itemsToYamlSnippet / itemsFromYamlText', () => {
  it('round-trips a single item losslessly (volatile fields stripped)', () => {
    const yaml = itemsToYamlSnippet([voiceItem]);
    const [restored] = itemsFromYamlText(yaml);
    expect(restored.type).toBe('voice');
    expect(restored.id).toBe('voice_1');
    expect((restored as VoiceItem).text).toBe('ミズクラゲは刺胞動物なのだ');
    expect((restored as VoiceItem).expressionTimeline).toEqual([
      { time: 1.5, expression: 'shock' },
    ]);
    // Blob URLs are runtime-only and must not leak into the snippet.
    expect(yaml).not.toContain('audioBlobUrl');
  });

  it('round-trips multiple items via the voixItems wrapper', () => {
    const yaml = itemsToYamlSnippet([voiceItem, textItem]);
    const restored = itemsFromYamlText(yaml);
    expect(restored).toHaveLength(2);
    expect(restored[1].type).toBe('text');
    expect((restored[1] as TextItem).text).toBe('傘の直径は最大40cm');
    expect(restored[1].keyframes).toHaveLength(1);
  });

  it('accepts a bare item mapping and a bare list', () => {
    const single = itemsFromYamlText('type: text\ntext: hello\nstartTime: 1\nduration: 2\n');
    expect(single).toHaveLength(1);
    expect(single[0].type).toBe('text');
    const list = itemsFromYamlText('- type: text\n  text: a\n- type: text\n  text: b\n');
    expect(list).toHaveLength(2);
  });

  it('returns [] for garbage and non-item YAML', () => {
    expect(itemsFromYamlText('')).toEqual([]);
    expect(itemsFromYamlText('::::not yaml')).toEqual([]);
    expect(itemsFromYamlText('42')).toEqual([]);
  });
});

describe('validateScriptYaml', () => {
  it('flags character-config typos with a suggestion', () => {
    const issues = validateScriptYaml(
      'config:\n  characters:\n    zundamon:\n      positon: left\n',
      characters
    );
    expect(issues).toHaveLength(1);
    expect(issues[0].path).toBe('config.characters.zundamon');
    expect(issues[0].message).toContain('"positon"');
    expect(issues[0].message).toContain('"position"');
  });

  it('flags silently-dropped keys in dialogue lines', () => {
    const issues = validateScriptYaml('- z: こんにちわ\n  sse: pop\n', characters);
    expect(issues.some((i) => i.message.includes('"sse"') && i.message.includes('"se"'))).toBe(true);
  });

  it('flags unknown speakers', () => {
    const issues = validateScriptYaml('- 存在しないキャラ: こんにちわ\n', characters);
    expect(issues.some((i) => i.message.includes('matches no character'))).toBe(true);
  });

  it('stays quiet for valid scripts', () => {
    const yaml = [
      'config:',
      '  characters:',
      '    zundamon:',
      '      position: left',
      '- z: ミズクラゲを解説するのだ',
      '- z(smile):',
      '    text: よろしくなのだ',
      '    se: pop',
      '- pause: 0.5',
    ].join('\n');
    expect(validateScriptYaml(yaml, characters)).toEqual([]);
  });

  it('reports YAML syntax errors without throwing', () => {
    const issues = validateScriptYaml('- z: "unterminated\n', characters);
    expect(issues.length).toBeGreaterThan(0);
  });

  it('returns [] for empty documents', () => {
    expect(validateScriptYaml('', characters)).toEqual([]);
  });
});
