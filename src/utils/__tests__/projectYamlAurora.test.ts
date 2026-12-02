import { describe, expect, it } from 'vitest';
import { projectFromYaml } from '../projectYaml';
import type { Character, TextItem } from '../../types';

const YAML = `
format: voix-project
version: 1.1.0
name: Aurora test
timeline:
  duration: 12
  fps: 60
  width: 1920
  height: 1080
  overlayFps: 60
characters:
  - id: reimu
    name: Reimu
    ttsProviderId: voicevox
    speakerId: 2
    position: left
    scale: 0.9
    customX: -120
    idleMotion: bob
    idleMotionAmount: 3
    idleMotionSpeed: 0.8
    avatar:
      idle: /characters/reimu.png
      mouths:
        a: /characters/reimu_a.png
    subtitleStyle:
      textColor: '#24406b'
      fontSize: 56
      fontFamily: "'Zen Maru Gothic'"
      fontWeight: '900'
      strokeColor: '#ffffff'
      strokeWidth: 0
      outerStrokeWidth: 0
      bgStyle: none
      yOffsetPercent: 10
      maxWidthPercent: 52
      bubble:
        enabled: true
        fillColor: '#fffdf8'
        borderColor: '#ff7fa8'
        borderWidth: 5
        radius: 34
        paddingX: 40
        paddingY: 20
items:
  - id: title
    type: text
    text: 'オーロラ'
    startTime: 0
    duration: 4
    layer: 4
    charAnimation: wave
    charAnimationAmplitude: 7
    charAnimationSpeed: 1.2
    charAnimationDelay: 0.05
    style:
      textColor: '#2f7de1'
      fontSize: 96
      fontFamily: "'Yusei Magic'"
      fontWeight: '900'
      strokeColor: '#ffffff'
      strokeWidth: 14
      outerStrokeColor: '#24406b'
      outerStrokeWidth: 20
      bgStyle: none
      yOffsetPercent: 20
`;

describe('projectFromYaml aurora features', () => {
  const project = projectFromYaml(YAML);
  const reimu = project.characters.find((char) => char.id === 'reimu') as Character;
  const title = project.items.find((item) => item.id === 'title') as TextItem;

  it('keeps character idle motion settings', () => {
    expect(reimu.idleMotion).toBe('bob');
    expect(reimu.idleMotionAmount).toBe(3);
    expect(reimu.idleMotionSpeed).toBe(0.8);
    expect(reimu.scale).toBe(0.9);
    expect(reimu.customX).toBe(-120);
  });

  it('keeps the AquesTalk provider and voice key', () => {
    expect(reimu.ttsProviderId).toBe('voicevox');
    const aquestalk = projectFromYaml(
      YAML.replace("ttsProviderId: voicevox", "ttsProviderId: aquestalk\n    ttsVoice: f1")
    );
    const char = aquestalk.characters.find((c) => c.id === 'reimu') as Character;
    expect(char.ttsProviderId).toBe('aquestalk');
    expect(char.ttsVoice).toBe('f1');
  });

  it('normalises the subtitle bubble and max width', () => {
    expect(reimu.subtitleStyle.maxWidthPercent).toBe(52);
    expect(reimu.subtitleStyle.bubble?.enabled).toBe(true);
    expect(reimu.subtitleStyle.bubble?.borderColor).toBe('#ff7fa8');
    expect(reimu.subtitleStyle.bubble?.borderWidth).toBe(5);
    expect(reimu.subtitleStyle.bubble?.paddingX).toBe(40);
    expect(reimu.subtitleStyle.bubble?.shadow).toBe(true);
  });

  it('keeps per-character text animation settings', () => {
    expect(title.charAnimation).toBe('wave');
    expect(title.charAnimationAmplitude).toBe(7);
    expect(title.charAnimationSpeed).toBe(1.2);
    expect(title.charAnimationDelay).toBe(0.05);
  });
});
