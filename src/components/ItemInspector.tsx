import React, { useEffect, useState } from 'react';
import {
  X,
  Trash2,
  Crosshair,
  Volume2,
  Image as ImageIcon,
  Music,
  Type,
  MessageSquare,
  Film,
  FolderOpen,
  Wand2,
  ChevronUp,
  ChevronDown,
  Diamond,
  Plus,
  Sparkles,
} from 'lucide-react';
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import { getCharacterExpressionOptions } from '../utils/defaultCharacters';
import {
  AudioItem,
  BlendMode,
  Character,
  ImageItem,
  ItemAnimation,
  ItemEffects,
  KeyframeEasing,
  ShapeItem,
  SubtitleStyle,
  TextItem,
  TimelineItem,
  TransformKeyframe,
  VoiceItem,
} from '../types';
import { toAssetUrl } from '../utils/imageUtils';
import { SUBTITLE_PRESETS } from '../utils/subtitlePresets';
import { SHAPE_PRESETS, shapePresetPatch } from '../utils/shapePresets';
import {
  addSnapshotKeyframe,
  getItemBaseTransform,
  sampleKeyframes,
} from '../render/keyframes';
import { normalizeItemEffects } from '../render/itemEffects';
import { ItemPreset, deletePreset, listPresets, savePreset } from '../services/presetService';
import { BLEND_MODES } from '../render/blendModes';
import { SOUND_EFFECT_PRESETS, soundEffectManager } from '../utils/soundEffects';
import { tuneVoiceWithAI, VOICE_TONE_PRESETS } from '../utils/voiceTonePresets';
import { proposeItemMotion } from '../services/aiService';

interface ItemInspectorProps {
  isOpen: boolean;
  item: TimelineItem | null;
  characters: Character[];
  /** Project resolution, used to size shape presets. */
  projectWidth: number;
  projectHeight: number;
  /** Playhead position in seconds, used by the keyframe editor. */
  currentTime: number;
  onClose: () => void;
  onUpdate: (id: string, updates: Partial<TimelineItem>) => void;
  onDelete: (id: string) => void;
  onSeek: (time: number) => void;
  onSynthesize: (id: string) => void;
  onDuplicate: (id: string) => void;
  /** Optional: copy this item as an editable YAML snippet (Ctrl+Shift+C). */
  onCopyAsYaml?: (id: string) => void;
}

const labelClass = 'text-[10px] font-mono uppercase tracking-wider text-[#8e918f]';
const inputClass =
  'w-full bg-[#0d0e10] border border-[#2a2c30] rounded-sm px-2.5 py-1.5 text-xs text-[#e3e3e3] focus:outline-none focus:border-[#8ab4f8]';

const ANIMATION_OPTIONS: Array<{ value: ItemAnimation; label: string }> = [
  { value: 'none', label: 'None' },
  { value: 'fade', label: 'Fade' },
  { value: 'slide-up', label: 'Slide up' },
  { value: 'slide-down', label: 'Slide down' },
  { value: 'slide-left', label: 'Slide left' },
  { value: 'slide-right', label: 'Slide right' },
  { value: 'zoom', label: 'Zoom' },
  { value: 'pop', label: 'Pop' },
];

const Field: React.FC<{ label: string; children: React.ReactNode; className?: string }> = ({
  label,
  children,
  className,
}) => (
  <label className={`space-y-1 block ${className || ''}`}>
    <span className={labelClass}>{label}</span>
    {children}
  </label>
);

const NumberField: React.FC<{
  label: string;
  value: number | undefined;
  onChange: (value: number) => void;
  step?: number;
  min?: number;
  max?: number;
}> = ({ label, value, onChange, step = 0.01, min, max }) => (
  <Field label={label}>
    <input
      type="number"
      value={Number.isFinite(value as number) ? value : 0}
      step={step}
      min={min}
      max={max}
      onChange={(e) => onChange(Number(e.target.value))}
      className={inputClass}
    />
  </Field>
);

const SliderField: React.FC<{
  label: string;
  value: number | undefined;
  onChange: (value: number) => void;
  min: number;
  max: number;
  step: number;
}> = ({ label, value, onChange, min, max, step }) => (
  <Field label={`${label}  (${(value ?? 0).toFixed(2)})`}>
    <input
      type="range"
      min={min}
      max={max}
      step={step}
      value={value ?? 0}
      onChange={(e) => onChange(Number(e.target.value))}
      className="w-full accent-[#3b82f6]"
    />
  </Field>
);

const ColorField: React.FC<{
  label: string;
  value: string | undefined;
  onChange: (value: string) => void;
}> = ({ label, value, onChange }) => (
  <Field label={label}>
    <div className="flex items-center gap-1.5">
      <input
        type="color"
        value={/^#[0-9a-fA-F]{6}$/.test(value || '') ? value : '#ffffff'}
        onChange={(e) => onChange(e.target.value)}
        className="w-7 h-7 bg-transparent border border-[#2a2c30] rounded-sm cursor-pointer p-0.5"
      />
      <input value={value || ''} onChange={(e) => onChange(e.target.value)} className={inputClass} />
    </div>
  </Field>
);

const EffectsSection: React.FC<{
  item: TextItem | ImageItem | ShapeItem;
  onUpdate: (id: string, updates: Partial<TimelineItem>) => void;
}> = ({ item, onUpdate }) => {
  const effects = item.effects ?? {};
  const set = (key: keyof ItemEffects, value: number) => {
    onUpdate(item.id, {
      effects: normalizeItemEffects({ ...effects, [key]: value }),
    } as Partial<TimelineItem>);
  };
  const reset = () => onUpdate(item.id, { effects: undefined } as Partial<TimelineItem>);

  return (
    <section className="border-t border-[#242629] pt-4 space-y-3">
      <div className="flex items-center justify-between">
        <span className={labelClass}>Visual effects</span>
        <button
          type="button"
          onClick={reset}
          disabled={!item.effects}
          className="px-2 py-0.5 text-[10px] font-mono bg-[#181a1d] border border-[#2a2c30] rounded-sm text-[#c4c7c5] hover:text-white disabled:opacity-40"
        >
          Reset
        </button>
      </div>
      <Field label="Blend mode">
        <select
          value={item.blendMode ?? 'normal'}
          onChange={(e) =>
            onUpdate(item.id, {
              blendMode: e.target.value as BlendMode,
            } as Partial<TimelineItem>)
          }
          className={inputClass}
        >
          {BLEND_MODES.map((mode) => (
            <option key={mode} value={mode}>
              {mode}
            </option>
          ))}
        </select>
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <SliderField
          label="Brightness"
          value={effects.brightness ?? 1}
          min={0}
          max={3}
          step={0.01}
          onChange={(value) => set('brightness', value)}
        />
        <SliderField
          label="Contrast"
          value={effects.contrast ?? 1}
          min={0}
          max={3}
          step={0.01}
          onChange={(value) => set('contrast', value)}
        />
        <SliderField
          label="Saturation"
          value={effects.saturation ?? 1}
          min={0}
          max={3}
          step={0.01}
          onChange={(value) => set('saturation', value)}
        />
        <SliderField
          label="Blur (px)"
          value={effects.blur ?? 0}
          min={0}
          max={30}
          step={0.5}
          onChange={(value) => set('blur', value)}
        />
        <SliderField
          label="Hue rotate (°)"
          value={effects.hueRotate ?? 0}
          min={-180}
          max={180}
          step={1}
          onChange={(value) => set('hueRotate', value)}
        />
        <SliderField
          label="Grayscale"
          value={effects.grayscale ?? 0}
          min={0}
          max={1}
          step={0.01}
          onChange={(value) => set('grayscale', value)}
        />
        <SliderField
          label="Sepia"
          value={effects.sepia ?? 0}
          min={0}
          max={1}
          step={0.01}
          onChange={(value) => set('sepia', value)}
        />
        <SliderField
          label="Invert"
          value={effects.invert ?? 0}
          min={0}
          max={1}
          step={0.01}
          onChange={(value) => set('invert', value)}
        />
      </div>
    </section>
  );
};

const EASING_OPTIONS: Array<{ value: KeyframeEasing; label: string }> = [
  { value: 'linear', label: 'Linear' },
  { value: 'ease-in', label: 'Ease in' },
  { value: 'ease-out', label: 'Ease out' },
  { value: 'ease-in-out', label: 'Ease in-out' },
  { value: 'back', label: 'Back (overshoot)' },
  { value: 'bounce', label: 'Bounce' },
  { value: 'elastic', label: 'Elastic (spring)' },
  { value: 'hold', label: 'Hold' },
];

/**
 * Save this item's reusable settings (style, motion, voice tuning...) under a
 * name and re-apply them to other items of the same type. Presets live in
 * ~/.config/voix/presets.yaml so they persist and can be hand-edited.
 */
const PresetSection: React.FC<{
  item: TimelineItem;
  onUpdate: (id: string, updates: Partial<TimelineItem>) => void;
}> = ({ item, onUpdate }) => {
  const [presets, setPresets] = useState<ItemPreset[]>([]);
  const [selectedId, setSelectedId] = useState('');
  const [newName, setNewName] = useState('');
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    listPresets()
      .then((all) => {
        if (!cancelled) setPresets(all.filter((p) => p.itemType === item.type));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [item.type]);

  const matching = presets.filter((p) => p.itemType === item.type);

  const handleApply = () => {
    const preset = matching.find((p) => p.id === selectedId);
    if (!preset) return;
    onUpdate(item.id, { ...preset.data } as Partial<TimelineItem>);
    setMessage(`Applied "${preset.name}"`);
  };

  const handleSave = async () => {
    const next = await savePreset(newName || `${item.type} preset`, item);
    setPresets(next.filter((p) => p.itemType === item.type));
    setNewName('');
    setMessage('Preset saved to ~/.config/voix/presets.yaml');
  };

  const handleDelete = async () => {
    if (!selectedId) return;
    const next = await deletePreset(selectedId);
    setPresets(next.filter((p) => p.itemType === item.type));
    setSelectedId('');
    setMessage('Preset deleted');
  };

  return (
    <section className="border-t border-[#242629] pt-3 space-y-2">
      <div className="flex items-center justify-between gap-2">
        <span className={labelClass}>Preset</span>
        {message && (
          <span className="text-[10px] font-mono text-[#8ab4f8] truncate" title={message}>
            {message}
          </span>
        )}
      </div>
      <div className="flex items-center gap-1.5">
        <select
          value={selectedId}
          onChange={(e) => {
            setSelectedId(e.target.value);
            setMessage(null);
          }}
          className={`${inputClass} flex-1`}
          title="Reusable settings captured from another item of this type"
        >
          <option value="">{matching.length > 0 ? 'Choose a preset…' : 'No presets yet'}</option>
          {matching.map((preset) => (
            <option key={preset.id} value={preset.id}>
              {preset.name}
            </option>
          ))}
        </select>
        <button
          type="button"
          onClick={handleApply}
          disabled={!selectedId}
          className="px-2 py-1.5 text-[11px] bg-[#1a1c1f] hover:bg-[#242629] border border-[#2a2c30] rounded-sm text-[#c4c7c5] disabled:opacity-40 font-mono"
          title="Apply the selected preset to this item"
        >
          Apply
        </button>
        <button
          type="button"
          onClick={handleDelete}
          disabled={!selectedId}
          className="p-1.5 text-[#8e918f] hover:text-rose-300 disabled:opacity-40"
          title="Delete the selected preset"
        >
          <Trash2 className="w-3.5 h-3.5" />
        </button>
      </div>
      <div className="flex items-center gap-1.5">
        <input
          value={newName}
          onChange={(e) => {
            setNewName(e.target.value);
            setMessage(null);
          }}
          placeholder="Save current settings as…"
          className={`${inputClass} flex-1`}
        />
        <button
          type="button"
          onClick={handleSave}
          className="px-2 py-1.5 text-[11px] bg-[#1a2b3d] hover:bg-[#24384f] border border-[#2a4a6a] rounded-sm text-[#c2e7ff] font-mono"
          title="Capture this item's style/motion/tuning as a reusable preset"
        >
          Save
        </button>
      </div>
    </section>
  );
};

/**
 * YMM4-style transform keyframes. Keys store only the values the user edits;
 * the sampler fills the rest from the previous key or the item's base values.
 */
const KeyframeSection: React.FC<{
  item: TextItem | ImageItem | ShapeItem | VoiceItem;
  currentTime: number;
  onUpdate: (id: string, updates: Partial<TimelineItem>) => void;
  onSeek: (time: number) => void;
}> = ({ item, currentTime, onUpdate, onSeek }) => {
  const [selectedKeyId, setSelectedKeyId] = useState<string | null>(null);
  const keys = [...(item.keyframes ?? [])].sort((a, b) => a.time - b.time);
  const localTime = Math.max(0, Math.min(item.duration, currentTime - item.startTime));
  const base = getItemBaseTransform(item);
  const selected = keys.find((key) => key.id === selectedKeyId) ?? null;
  const resolved = selected ? sampleKeyframes(keys, selected.time, base) : base;
  const unit = item.type === 'text' ? '%' : item.type === 'voice' ? '% off' : 'px';
  const duration = Math.max(0.05, item.duration);

  const commit = (next: TransformKeyframe[]) => {
    const sorted = [...next].sort((a, b) => a.time - b.time);
    onUpdate(item.id, {
      keyframes: sorted.length > 0 ? sorted : undefined,
    } as Partial<TimelineItem>);
  };

  const addKeyframe = () => {
    const result = addSnapshotKeyframe(item, currentTime);
    if (!result.existed) commit(result.keyframes);
    setSelectedKeyId(result.keyframe.id);
  };

  const updateSelected = (updates: Partial<TransformKeyframe>) => {
    if (!selected) return;
    commit(keys.map((key) => (key.id === selected.id ? { ...key, ...updates } : key)));
  };

  return (
    <section className="border-t border-[#242629] pt-4 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <span className={labelClass}>Keyframes</span>
          <p className="text-[10px] font-mono text-[#6f7276] mt-0.5">
            Transform units: {item.type === 'text' ? 'canvas percent' : 'project pixels'}
          </p>
        </div>
        <button
          type="button"
          onClick={addKeyframe}
          title="Add a keyframe at the playhead (K)"
          className="px-2 py-1 text-[11px] font-mono bg-[#10202c] border border-[#2a3b4d] rounded-sm text-[#8ab4f8] hover:bg-[#163042] flex items-center gap-1 flex-shrink-0"
        >
          <Plus className="w-3 h-3" /> Key at {localTime.toFixed(2)}s
        </button>
      </div>

      {keys.length === 0 ? (
        <p className="text-[10px] font-mono text-[#6f7276] leading-relaxed">
          No keyframes. Place the playhead inside this item, click “Key at …”, then edit X/Y,
          scale, rotation or opacity. Values between keys are interpolated in preview and export.
        </p>
      ) : (
        <>
          <div className="relative h-7 bg-[#0b0c0e] border border-[#242629] rounded-sm overflow-hidden">
            <div
              className="absolute top-0 bottom-0 w-px bg-[#8ab4f8]/60 pointer-events-none"
              style={{ left: `${(localTime / duration) * 100}%` }}
            />
            {keys.map((key) => (
              <button
                key={key.id}
                type="button"
                title={`Seek to ${key.time.toFixed(2)}s`}
                onClick={() => {
                  setSelectedKeyId(key.id);
                  onSeek(item.startTime + key.time);
                }}
                className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 p-0.5 text-[#f8d66d] hover:text-white"
                style={{ left: `${(Math.min(duration, Math.max(0, key.time)) / duration) * 100}%` }}
              >
                <Diamond
                  className="w-3 h-3"
                  fill={key.id === selectedKeyId ? 'currentColor' : 'none'}
                />
              </button>
            ))}
          </div>

          <div className="space-y-1">
            {keys.map((key) => {
              const active = key.id === selectedKeyId;
              return (
                <div
                  key={key.id}
                  className={`flex items-center gap-1.5 rounded-sm border px-1.5 py-1 ${
                    active
                      ? 'border-[#8ab4f8]/60 bg-[#10202c]'
                      : 'border-[#2a2c30] bg-[#101113]'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedKeyId(key.id);
                      onSeek(item.startTime + key.time);
                    }}
                    className="p-0.5 text-[#f8d66d] hover:text-white"
                    title="Select and seek to this keyframe"
                  >
                    <Diamond className="w-3 h-3" fill={active ? 'currentColor' : 'none'} />
                  </button>
                  <input
                    type="number"
                    value={key.time}
                    step={0.01}
                    min={0}
                    max={duration}
                    onChange={(e) => {
                      const nextTime = Math.max(
                        0,
                        Math.min(duration, Number(e.target.value) || 0)
                      );
                      commit(
                        keys.map((entry) =>
                          entry.id === key.id ? { ...entry, time: nextTime } : entry
                        )
                      );
                    }}
                    className="w-16 bg-[#0d0e10] border border-[#2a2c30] rounded-sm px-1.5 py-0.5 text-[11px] text-[#e3e3e3] focus:outline-none focus:border-[#8ab4f8] font-mono"
                  />
                  <span className="text-[10px] font-mono text-[#6f7276]">s</span>
                  <select
                    value={key.easing || 'linear'}
                    onChange={(e) =>
                      commit(
                        keys.map((entry) =>
                          entry.id === key.id
                            ? { ...entry, easing: e.target.value as KeyframeEasing }
                            : entry
                        )
                      )
                    }
                    className="ml-auto bg-[#0d0e10] border border-[#2a2c30] rounded-sm px-1 py-0.5 text-[10px] text-[#c4c7c5] focus:outline-none focus:border-[#8ab4f8]"
                    title="Easing used from this key to the next one"
                  >
                    {EASING_OPTIONS.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={() => {
                      commit(keys.filter((entry) => entry.id !== key.id));
                      if (selectedKeyId === key.id) setSelectedKeyId(null);
                    }}
                    className="p-0.5 text-[#8e918f] hover:text-rose-300"
                    title="Delete keyframe"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </div>
              );
            })}
          </div>

          {selected && (
            <div className="grid grid-cols-2 gap-3 border-t border-[#242629] pt-3">
              <NumberField
                label={`X (${unit})`}
                value={resolved.x}
                step={1}
                onChange={(value) => updateSelected({ x: value })}
              />
              <NumberField
                label={`Y (${unit})`}
                value={resolved.y}
                step={1}
                onChange={(value) => updateSelected({ y: value })}
              />
              <NumberField
                label="Scale"
                value={resolved.scale}
                step={0.05}
                min={0.01}
                onChange={(value) => updateSelected({ scale: Math.max(0.01, value) })}
              />
              <NumberField
                label="Rotation (°)"
                value={resolved.rotation}
                step={1}
                onChange={(value) => updateSelected({ rotation: value })}
              />
              <SliderField
                label="Opacity"
                value={resolved.opacity}
                min={0}
                max={1}
                step={0.01}
                onChange={(value) => updateSelected({ opacity: value })}
              />
              <p className="col-span-2 text-[10px] text-[#6f7276] font-mono leading-relaxed">
                Editing a field writes it to the selected key. Untouched fields keep inheriting
                the previous key, so you only animate what you need.
              </p>
            </div>
          )}
        </>
      )}
    </section>
  );
};

const TypeBadge: React.FC<{ type: TimelineItem['type'] }> = ({ type }) => {
  const map: Record<string, { icon: React.ComponentType<{ className?: string }>; label: string }> = {
    voice: { icon: MessageSquare, label: 'Voice / Subtitle' },
    text: { icon: Type, label: 'Text / Telop' },
    image: { icon: ImageIcon, label: 'Image' },
    audio: { icon: Music, label: 'BGM / SE' },
    video: { icon: Film, label: 'Video' },
  };
  const entry = map[type];
  const Icon = entry.icon;
  return (
    <span className="inline-flex items-center gap-1.5 text-[10px] font-mono uppercase tracking-wider text-[#8ab4f8] border border-[#2a3b4d] bg-[#10202c] rounded px-2 py-0.5">
      <Icon className="w-3 h-3" />
      {entry.label}
    </span>
  );
};

export const ItemInspector: React.FC<ItemInspectorProps> = ({
  isOpen,
  item,
  characters,
  projectWidth,
  projectHeight,
  currentTime,
  onClose,
  onUpdate,
  onDelete,
  onSeek,
  onSynthesize,
  onDuplicate,
  onCopyAsYaml,
}) => {
  const [terminalCmd, setTerminalCmd] = useState('');
  const [terminalOutput, setTerminalOutput] = useState('');
  const [aiProposing, setAiProposing] = useState(false);
  const [aiProposalNote, setAiProposalNote] = useState('');

  useEffect(() => {
    if (item?.type === 'voice') {
      setTerminalCmd(item.terminal?.cmd || '');
      setTerminalOutput(item.terminal?.output || '');
    }
  }, [item?.id, item?.type, item?.type === 'voice' ? item.terminal?.cmd : '']);

  if (!isOpen || !item) return null;

  const patch = (updates: Partial<TimelineItem>) => onUpdate(item.id, updates);

  const pickSource = async (kind: 'image' | 'audio') => {
    try {
      const picked = await openDialog({
        title: kind === 'image' ? 'Select image' : 'Select audio',
        multiple: false,
        filters:
          kind === 'image'
            ? [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'] }]
            : [{ name: 'Audio', extensions: ['wav', 'mp3', 'ogg', 'flac', 'm4a', 'aac', 'opus'] }],
      });
      if (picked && typeof picked === 'string') {
        patch({ src: picked } as Partial<TimelineItem>);
      }
    } catch (err) {
      console.warn('File picker failed:', err);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/65 flex items-center justify-center p-4">
      <div className="w-full max-w-2xl max-h-[92vh] overflow-hidden bg-[#141517] border border-[#2c2e32] rounded-none flex flex-col">
        <div className="px-4 py-3 border-b border-[#242629] flex items-center justify-between flex-shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <TypeBadge type={item.type} />
            <span className="text-xs font-mono text-[#6f7276] truncate">{item.id}</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded hover:bg-[#24272b] text-[#8e918f] hover:text-white"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          <section className="grid grid-cols-2 gap-3">
            <Field label="Name" className="col-span-2">
              <input
                value={item.name}
                onChange={(e) => patch({ name: e.target.value })}
                className={inputClass}
              />
            </Field>
            <NumberField
              label="Start (s)"
              value={item.startTime}
              step={0.01}
              min={0}
              onChange={(value) => patch({ startTime: Math.max(0, value) })}
            />
            <NumberField
              label="Duration (s)"
              value={item.duration}
              step={0.01}
              min={0.05}
              onChange={(value) => patch({ duration: Math.max(0.05, value) })}
            />
          </section>

          <PresetSection item={item} onUpdate={onUpdate} />

          <section className="grid grid-cols-2 gap-3">
            <Field label="Layer (higher renders in front)" className="col-span-2">
              <div className="flex items-center gap-1.5">
                <input
                  type="number"
                  value={item.layer}
                  onChange={(e) => patch({ layer: Number(e.target.value) })}
                  className={inputClass}
                />
                <button
                  type="button"
                  title="Move one layer forward"
                  onClick={() => patch({ layer: item.layer + 1 })}
                  className="px-2 py-1.5 bg-[#181a1d] border border-[#2a2c30] rounded-sm text-[#c4c7c5] hover:text-white"
                >
                  <ChevronUp className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  title="Move one layer backward"
                  onClick={() => patch({ layer: Math.max(0, item.layer - 1) })}
                  className="px-2 py-1.5 bg-[#181a1d] border border-[#2a2c30] rounded-sm text-[#c4c7c5] hover:text-white"
                >
                  <ChevronDown className="w-3.5 h-3.5" />
                </button>
              </div>
            </Field>
            <div className="col-span-2 flex flex-wrap items-center gap-3 pt-1">
              <button
                type="button"
                onClick={() => onSeek(item.startTime)}
                className="px-2 py-1 text-[11px] font-mono bg-[#181a1d] border border-[#2a2c30] rounded-sm text-[#c4c7c5] hover:text-white flex items-center gap-1"
              >
                <Crosshair className="w-3 h-3" /> Seek to start
              </button>
              <label className="flex items-center gap-1.5 text-[11px] font-mono text-[#c4c7c5] cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(item.hidden)}
                  onChange={(e) => patch({ hidden: e.target.checked })}
                  className="accent-[#3b82f6]"
                />
                Hidden
              </label>
              <label className="flex items-center gap-1.5 text-[11px] font-mono text-[#c4c7c5] cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(item.locked)}
                  onChange={(e) => patch({ locked: e.target.checked })}
                  className="accent-[#3b82f6]"
                />
                Locked
              </label>
              <button
                type="button"
                onClick={() => onCopyAsYaml?.(item.id)}
                disabled={!onCopyAsYaml}
                className="ml-auto px-2 py-1 text-[11px] font-mono bg-[#181a1d] border border-[#2a2c30] rounded-sm text-[#c4c7c5] hover:text-white disabled:opacity-40"
                title="Copy this item as an editable YAML snippet — paste into the timeline with Ctrl+Shift+V"
              >
                Copy as YAML
              </button>
              <button
                type="button"
                onClick={() => onDuplicate(item.id)}
                className="px-2 py-1 text-[11px] font-mono bg-[#181a1d] border border-[#2a2c30] rounded-sm text-[#c4c7c5] hover:text-white"
              >
                Duplicate
              </button>
              <button
                type="button"
                onClick={() => {
                  onDelete(item.id);
                  onClose();
                }}
                className="px-2 py-1 text-[11px] font-mono bg-[#2a1518] border border-[#4c1d24] rounded-sm text-rose-300 hover:text-rose-200 flex items-center gap-1"
              >
                <Trash2 className="w-3 h-3" /> Delete
              </button>
            </div>
          </section>

          {item.type === 'voice' && (() => {
            const voice = item as VoiceItem;
            return (
              <>
                <section className="border-t border-[#242629] pt-4 grid grid-cols-2 gap-3">
                  <Field label="Character" className="col-span-2">
                    <select
                      value={voice.characterId}
                      onChange={(e) => {
                        const character = characters.find((c) => c.id === e.target.value);
                        patch({
                          characterId: e.target.value,
                          name: character
                            ? `${character.name}: ${voice.text.slice(0, 12)}`
                            : voice.name,
                        } as Partial<TimelineItem>);
                      }}
                      className={inputClass}
                    >
                      {!characters.some((c) => c.id === voice.characterId) && (
                        <option value={voice.characterId}>{voice.characterId || '—'}</option>
                      )}
                      {characters.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  </Field>
                  <Field label={`Dialogue  (${voice.text.length} chars)`} className="col-span-2">
                    <textarea
                      value={voice.text}
                      onChange={(e) => patch({ text: e.target.value } as Partial<TimelineItem>)}
                      rows={3}
                      className={`${inputClass} resize-y leading-relaxed`}
                    />
                  </Field>
                  <Field label="Subtitle override (optional)" className="col-span-2">
                    <textarea
                      value={voice.subtitleText || ''}
                      onChange={(e) =>
                        patch({ subtitleText: e.target.value || undefined } as Partial<TimelineItem>)
                      }
                      rows={2}
                      className={`${inputClass} resize-y`}
                      placeholder="Leave empty to use the dialogue text"
                    />
                  </Field>
                  {/* Per-line subtitle tweaks layered over the character preset.
                      Full styling surface: layout, colors, strokes, plate,
                      ruby, shadow — everything the renderer reads per line. */}
                  {(() => {
                    const speaker = characters.find((c) => c.id === voice.characterId);
                    const sp = speaker?.subtitleStyle;
                    const ov = voice.subtitleOverride ?? {};
                    const eff = {
                      fontSize: ov.fontSize ?? sp?.fontSize ?? 44,
                      textColor: ov.textColor ?? sp?.textColor ?? '#24406b',
                      yOffsetPercent: ov.yOffsetPercent ?? sp?.yOffsetPercent ?? 10,
                      xOffsetPercent: ov.xOffsetPercent ?? sp?.xOffsetPercent ?? 50,
                      maxWidthPercent: ov.maxWidthPercent ?? sp?.maxWidthPercent ?? 90,
                      lineHeight: ov.lineHeight ?? sp?.lineHeight ?? 1.32,
                      letterSpacing: ov.letterSpacing ?? sp?.letterSpacing ?? 0,
                      fontWeight: ov.fontWeight ?? sp?.fontWeight ?? '900',
                      align: ov.align ?? sp?.align ?? 'center',
                      bgStyle: ov.bgStyle ?? sp?.bgStyle ?? 'none',
                      bgColor: ov.bgColor ?? sp?.bgColor ?? 'rgba(16, 20, 24, 0.82)',
                      rubyDisplay: ov.rubyDisplay ?? sp?.rubyDisplay ?? 'hidden',
                      strokeColor: ov.strokeColor ?? sp?.strokeColor ?? '#000000',
                      strokeWidth: ov.strokeWidth ?? sp?.strokeWidth ?? 0,
                      outerStrokeColor: ov.outerStrokeColor ?? sp?.outerStrokeColor ?? '#ffffff',
                      outerStrokeWidth: ov.outerStrokeWidth ?? sp?.outerStrokeWidth ?? 0,
                      hasShadow: ov.hasShadow ?? sp?.hasShadow ?? false,
                      shadowColor: ov.shadowColor ?? sp?.shadowColor ?? 'rgba(0, 0, 0, 0.8)',
                      shadowBlur: ov.shadowBlur ?? sp?.shadowBlur ?? 8,
                      shadowOffsetY: ov.shadowOffsetY ?? sp?.shadowOffsetY ?? 4,
                      bubbleBorderColor: ov.bubbleBorderColor ?? sp?.bubble?.borderColor ?? '#f06a9a',
                      bubbleEnabled: ov.bubbleEnabled ?? Boolean(sp?.bubble?.enabled),
                      bubbleTail: ov.bubbleTail ?? sp?.bubble?.tail?.side ?? 'none',
                    };
                    const setOv = (part: NonNullable<VoiceItem['subtitleOverride']>) =>
                      patch({ subtitleOverride: { ...ov, ...part } } as Partial<TimelineItem>);
                    const applyPreset = (presetId: string) => {
                      const preset = SUBTITLE_PRESETS.find((p) => p.id === presetId);
                      if (!preset) return;
                      const s = preset.style;
                      const next: NonNullable<VoiceItem['subtitleOverride']> = {};
                      if (s.fontSize !== undefined) next.fontSize = s.fontSize;
                      if (s.textColor !== undefined) next.textColor = s.textColor;
                      if (s.yOffsetPercent !== undefined) next.yOffsetPercent = s.yOffsetPercent;
                      if (s.xOffsetPercent !== undefined) next.xOffsetPercent = s.xOffsetPercent;
                      if (s.maxWidthPercent !== undefined) next.maxWidthPercent = s.maxWidthPercent;
                      if (s.lineHeight !== undefined) next.lineHeight = s.lineHeight;
                      if (s.letterSpacing !== undefined) next.letterSpacing = s.letterSpacing;
                      if (s.fontWeight !== undefined) next.fontWeight = s.fontWeight;
                      if (s.align !== undefined) next.align = s.align;
                      if (s.bgStyle !== undefined) next.bgStyle = s.bgStyle;
                      if (s.bgColor !== undefined) next.bgColor = s.bgColor;
                      if (s.rubyDisplay !== undefined) next.rubyDisplay = s.rubyDisplay;
                      if (s.strokeColor !== undefined) next.strokeColor = s.strokeColor;
                      if (s.strokeWidth !== undefined) next.strokeWidth = s.strokeWidth;
                      if (s.outerStrokeColor !== undefined) next.outerStrokeColor = s.outerStrokeColor;
                      if (s.outerStrokeWidth !== undefined) next.outerStrokeWidth = s.outerStrokeWidth;
                      if (s.hasShadow !== undefined) next.hasShadow = s.hasShadow;
                      if (s.shadowColor !== undefined) next.shadowColor = s.shadowColor;
                      if (s.shadowBlur !== undefined) next.shadowBlur = s.shadowBlur;
                      if (s.shadowOffsetY !== undefined) next.shadowOffsetY = s.shadowOffsetY;
                      if (s.bubble) {
                        next.bubbleEnabled = Boolean(s.bubble.enabled);
                        if (s.bubble.borderColor) next.bubbleBorderColor = s.bubble.borderColor;
                        if (s.bubble.tail?.side) next.bubbleTail = s.bubble.tail.side;
                      }
                      patch({ subtitleOverride: next } as Partial<TimelineItem>);
                    };
                    return (
                      <div className="col-span-2 border border-[#242629] rounded-sm p-2.5 bg-[#111214] space-y-2.5">
                        <div className="flex items-center justify-between">
                          <span className="voix-rule flex-1">Subtitle — this line</span>
                          {voice.subtitleOverride && (
                            <button
                              type="button"
                              onClick={() => patch({ subtitleOverride: undefined } as Partial<TimelineItem>)}
                              className="ml-2 text-[10px] px-1.5 py-0.5 rounded hover:bg-[#242629] text-[#8e918f] font-mono"
                              title="Reset to the character's subtitle style"
                            >
                              reset
                            </button>
                          )}
                        </div>
                        <Field label="Preset (apply to this line)">
                          <select
                            value=""
                            onChange={(e) => applyPreset(e.target.value)}
                            className={inputClass}
                          >
                            <option value="">Choose a preset…</option>
                            {SUBTITLE_PRESETS.map((p) => (
                              <option key={p.id} value={p.id}>
                                {p.name}
                              </option>
                            ))}
                          </select>
                        </Field>
                        <div className="voix-rule">Layout</div>
                        <div className="grid grid-cols-3 gap-2">
                          <NumberField
                            label="Size"
                            value={eff.fontSize}
                            step={2}
                            min={16}
                            max={96}
                            onChange={(value) => setOv({ fontSize: value })}
                          />
                          <NumberField
                            label="Y pos (%)"
                            value={eff.yOffsetPercent}
                            step={0.5}
                            min={0}
                            max={40}
                            onChange={(value) => setOv({ yOffsetPercent: value })}
                          />
                          <NumberField
                            label="X pos (%)"
                            value={eff.xOffsetPercent}
                            step={0.5}
                            min={0}
                            max={100}
                            onChange={(value) => setOv({ xOffsetPercent: value })}
                          />
                          <NumberField
                            label="Max width (%)"
                            value={eff.maxWidthPercent}
                            step={1}
                            min={20}
                            max={100}
                            onChange={(value) => setOv({ maxWidthPercent: value })}
                          />
                          <NumberField
                            label="Line height"
                            value={eff.lineHeight}
                            step={0.02}
                            min={0.8}
                            max={2.5}
                            onChange={(value) => setOv({ lineHeight: value })}
                          />
                          <NumberField
                            label="Letter spacing"
                            value={eff.letterSpacing}
                            step={0.5}
                            min={-4}
                            max={20}
                            onChange={(value) => setOv({ letterSpacing: value })}
                          />
                          <Field label="Weight">
                            <select
                              value={eff.fontWeight}
                              onChange={(e) =>
                                setOv({ fontWeight: e.target.value as '600' | '700' | '800' | '900' })
                              }
                              className={inputClass}
                            >
                              {['600', '700', '800', '900'].map((w) => (
                                <option key={w} value={w}>
                                  {w}
                                </option>
                              ))}
                            </select>
                          </Field>
                          <Field label="Align">
                            <select
                              value={eff.align}
                              onChange={(e) =>
                                setOv({ align: e.target.value as 'left' | 'center' | 'right' })
                              }
                              className={inputClass}
                            >
                              <option value="left">Left</option>
                              <option value="center">Center</option>
                              <option value="right">Right</option>
                            </select>
                          </Field>
                          <Field label="Ruby (reading)">
                            <select
                              value={eff.rubyDisplay}
                              onChange={(e) =>
                                setOv({
                                  rubyDisplay: e.target.value as 'above' | 'hidden' | 'inline',
                                })
                              }
                              className={inputClass}
                            >
                              <option value="above">Above (ruby)</option>
                              <option value="inline">Inline</option>
                              <option value="hidden">Hidden</option>
                            </select>
                          </Field>
                        </div>
                        <div className="voix-rule">Colors</div>
                        <div className="grid grid-cols-2 gap-2">
                          <ColorField
                            label="Text color"
                            value={eff.textColor}
                            onChange={(value) => setOv({ textColor: value })}
                          />
                          <ColorField
                            label="Bubble border"
                            value={eff.bubbleBorderColor}
                            onChange={(value) => setOv({ bubbleBorderColor: value })}
                          />
                        </div>
                        <div className="voix-rule">Strokes</div>
                        <div className="grid grid-cols-2 gap-2">
                          <ColorField
                            label="Inner stroke"
                            value={eff.strokeColor}
                            onChange={(value) => setOv({ strokeColor: value })}
                          />
                          <NumberField
                            label="Inner width"
                            value={eff.strokeWidth}
                            step={1}
                            min={0}
                            max={40}
                            onChange={(value) => setOv({ strokeWidth: value })}
                          />
                          <ColorField
                            label="Outer stroke"
                            value={eff.outerStrokeColor}
                            onChange={(value) => setOv({ outerStrokeColor: value })}
                          />
                          <NumberField
                            label="Outer width"
                            value={eff.outerStrokeWidth}
                            step={1}
                            min={0}
                            max={40}
                            onChange={(value) => setOv({ outerStrokeWidth: value })}
                          />
                        </div>
                        <div className="voix-rule">Plate &amp; shadow</div>
                        <div className="grid grid-cols-2 gap-2">
                          <Field label="Background">
                            <select
                              value={eff.bgStyle}
                              onChange={(e) =>
                                setOv({
                                  bgStyle: e.target.value as 'none' | 'pill' | 'banner',
                                })
                              }
                              className={inputClass}
                            >
                              <option value="none">None (stroke only)</option>
                              <option value="pill">Pill (movie band)</option>
                              <option value="banner">Banner</option>
                            </select>
                          </Field>
                          <ColorField
                            label="BG color"
                            value={eff.bgColor}
                            onChange={(value) => setOv({ bgColor: value })}
                          />
                          <label className="flex items-center gap-2 text-[10px] font-mono uppercase tracking-wider text-[#8e918f] pt-3 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={eff.hasShadow}
                              onChange={(e) => setOv({ hasShadow: e.target.checked })}
                              className="accent-[#3b82f6]"
                            />
                            Drop shadow
                          </label>
                          <NumberField
                            label="Shadow blur"
                            value={eff.shadowBlur}
                            step={1}
                            min={0}
                            max={60}
                            onChange={(value) => setOv({ shadowBlur: value })}
                          />
                          <NumberField
                            label="Shadow Y offset"
                            value={eff.shadowOffsetY}
                            step={1}
                            min={-30}
                            max={30}
                            onChange={(value) => setOv({ shadowOffsetY: value })}
                          />
                          <ColorField
                            label="Shadow color"
                            value={eff.shadowColor}
                            onChange={(value) => setOv({ shadowColor: value })}
                          />
                        </div>
                        <div className="voix-rule">Bubble</div>
                        <div className="grid grid-cols-2 gap-2">
                          <label className="flex items-center gap-2 text-[10px] font-mono uppercase tracking-wider text-[#8e918f] pt-3 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={eff.bubbleEnabled}
                              onChange={(e) => setOv({ bubbleEnabled: e.target.checked })}
                              className="accent-[#3b82f6]"
                            />
                            Speech bubble
                          </label>
                          <Field label="Bubble tail">
                            <select
                              value={eff.bubbleTail}
                              onChange={(e) =>
                                setOv({
                                  bubbleTail: e.target.value as 'left' | 'right' | 'none',
                                })
                              }
                              disabled={!eff.bubbleEnabled}
                              className={`${inputClass} disabled:opacity-40`}
                            >
                              <option value="left">Left ←</option>
                              <option value="right">Right →</option>
                              <option value="none">None</option>
                            </select>
                          </Field>
                        </div>
                      </div>
                    );
                  })()}
                  <Field label="Expression">
                    <select
                      value={voice.expression || 'default'}
                      onChange={(e) => patch({ expression: e.target.value } as Partial<TimelineItem>)}
                      className={inputClass}
                    >
                      {getCharacterExpressionOptions(
                        characters.find((c) => c.id === voice.characterId),
                        voice.expression
                      ).map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </Field>
                  <Field label="Expression timeline">
                    <div className="space-y-1.5">
                      {(voice.expressionTimeline ?? []).length === 0 && (
                        <p className="text-[10px] text-[#6f7276] font-mono leading-relaxed">
                          Change the expression mid-sentence (e.g. react at a word).
                          Keys inherit the Expression above until their time is reached.
                        </p>
                      )}
                      {(voice.expressionTimeline ?? [])
                        .slice()
                        .sort((a, b) => a.time - b.time)
                        .map((key) => (
                          <div key={`${key.time}-${key.expression}`} className="flex items-center gap-1.5">
                            <input
                              type="number"
                              min={0}
                              step={0.1}
                              value={key.time}
                              onChange={(e) => {
                                const time = Math.max(0, Number(e.target.value) || 0);
                                const next = (voice.expressionTimeline ?? [])
                                  .map((entry) =>
                                    entry === key ? { ...entry, time } : entry
                                  )
                                  .sort((a, b) => a.time - b.time);
                                patch({ expressionTimeline: next } as Partial<TimelineItem>);
                              }}
                              className="w-16 bg-[#0d0e10] border border-[#2a2c30] rounded-sm px-1.5 py-0.5 text-[11px] text-[#e3e3e3] focus:outline-none focus:border-[#8ab4f8] font-mono"
                              title="Seconds from the start of this line"
                            />
                            <select
                              value={key.expression}
                              onChange={(e) => {
                                const next = (voice.expressionTimeline ?? []).map((entry) =>
                                  entry === key ? { ...entry, expression: e.target.value } : entry
                                );
                                patch({ expressionTimeline: next } as Partial<TimelineItem>);
                              }}
                              className="flex-1 bg-[#0d0e10] border border-[#2a2c30] rounded-sm px-1 py-0.5 text-[11px] text-[#c4c7c5] focus:outline-none focus:border-[#8ab4f8]"
                            >
                              {getCharacterExpressionOptions(
                                characters.find((c) => c.id === voice.characterId),
                                key.expression
                              ).map((opt) => (
                                <option key={opt.value} value={opt.value}>
                                  {opt.label}
                                </option>
                              ))}
                            </select>
                            <button
                              type="button"
                              onClick={() => {
                                const next = (voice.expressionTimeline ?? []).filter(
                                  (entry) => entry !== key
                                );
                                patch({
                                  expressionTimeline: next.length > 0 ? next : undefined,
                                } as Partial<TimelineItem>);
                              }}
                              className="p-0.5 text-[#8e918f] hover:text-rose-300"
                              title="Remove this expression change"
                            >
                              <Trash2 className="w-3 h-3" />
                            </button>
                          </div>
                        ))}
                      <button
                        type="button"
                        onClick={() => {
                          const localTime = Math.max(
                            0,
                            Math.min(voice.duration, currentTime - voice.startTime)
                          );
                          const next = [
                            ...(voice.expressionTimeline ?? []),
                            { time: Number(localTime.toFixed(2)), expression: 'default' },
                          ].sort((a, b) => a.time - b.time);
                          patch({ expressionTimeline: next } as Partial<TimelineItem>);
                        }}
                        className="text-[10px] px-2 py-1 bg-[#1a1c1f] hover:bg-[#242629] border border-[#2a2c30] rounded-sm text-[#c4c7c5] font-mono"
                        title="Add an expression change at the playhead"
                      >
                        + At playhead
                      </button>
                    </div>
                  </Field>
                  <Field label="Animation">
                    <select
                      value={voice.anim || 'none'}
                      onChange={(e) => patch({ anim: e.target.value } as Partial<TimelineItem>)}
                      className={inputClass}
                    >
                      <option value="none">None (Default)</option>
                      <option value="bounce">Bounce (Off)</option>
                      <option value="screen-shake">Screen Shake</option>
                      <option value="flash">White Flash</option>
                      <option value="punch">Punch-in Zoom</option>
                      <option value="pop">Pop</option>
                      <option value="shake">Char Shake</option>
                      <option value="slide">Slide In</option>
                      <option value="fade">Fade</option>
                    </select>
                  </Field>
                  {/* AI proposes motion + subtitle tweaks for this line and
                      applies them in one click (Gemini when a key is set,
                      deterministic heuristics otherwise). */}
                  <div className="col-span-2">
                    <button
                      type="button"
                      disabled={aiProposing}
                      onClick={async () => {
                        if (!item) return;
                        setAiProposing(true);
                        setAiProposalNote('');
                        try {
                          const speaker = characters.find((c) => c.id === voice.characterId);
                          const proposal = await proposeItemMotion({
                            itemType: 'voice',
                            text: voice.text,
                            subtitleText: voice.subtitleText,
                            duration: voice.duration,
                            characterName: speaker?.name,
                            expressionNotes: (
                              speaker as (typeof speaker & { expressionNotes?: Record<string, string> }) | undefined
                            )?.expressionNotes,
                            apiKey: localStorage.getItem('gemini_api_key') || undefined,
                          });
                          patch({
                            ...(proposal.anim ? { anim: proposal.anim } : {}),
                            ...(proposal.expression ? { expression: proposal.expression } : {}),
                            ...(proposal.subtitleOverride && Object.keys(proposal.subtitleOverride).length
                              ? { subtitleOverride: proposal.subtitleOverride as VoiceItem['subtitleOverride'] }
                              : {}),
                            ...(proposal.keyframes && proposal.keyframes.length >= 2
                              ? {
                                  keyframes: proposal.keyframes.map((k, i) => ({
                                    id: `ai-kf-${i}`,
                                    time: k.time,
                                    x: k.x,
                                    y: k.y,
                                    scale: k.scale,
                                    rotation: k.rotation,
                                  })),
                                }
                              : {}),
                          } as Partial<TimelineItem>);
                          setAiProposalNote(proposal.notes || '提案を適用しました');
                        } catch (err) {
                          console.warn(err);
                          setAiProposalNote('提案の取得に失敗しました');
                        } finally {
                          setAiProposing(false);
                        }
                      }}
                      className="w-full px-2 py-1.5 rounded-md bg-violet-500/10 hover:bg-violet-500/20 disabled:opacity-50 border border-violet-500/30 text-violet-300 text-[10px] font-mono flex items-center justify-center gap-1.5 transition"
                      title="AI proposes motion, expression and subtitle tweaks for this line and applies them"
                    >
                      <Sparkles className="w-3 h-3 text-violet-400" />
                      {aiProposing ? 'AI thinking…' : 'AI Propose (動き・表情・字幕)'}
                    </button>
                    {aiProposalNote && (
                      <p className="mt-1 text-[10px] text-[#8e918f] font-mono leading-relaxed">{aiProposalNote}</p>
                    )}
                  </div>
                  <div className="col-span-2 pt-1 pb-1">
                    <div className="flex items-center justify-between mb-1.5">
                      <span className="text-[10px] font-mono text-[#808388] uppercase tracking-wider">
                        Speaking Tone &amp; Calibration
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          const tuned = tuneVoiceWithAI(voice.text);
                          patch({
                            speedScale: tuned.speedScale,
                            pitchScale: tuned.pitchScale,
                            intonationScale: tuned.intonationScale,
                            volumeScale: tuned.volumeScale,
                            expression: tuned.expression,
                            anim: tuned.anim,
                            se: tuned.se || voice.se,
                          } as Partial<TimelineItem>);
                        }}
                        className="px-2 py-0.5 rounded-md bg-blue-500/10 hover:bg-blue-500/20 border border-blue-500/30 text-blue-300 text-[10px] font-mono flex items-center gap-1 transition"
                        title="AI Voice Auto-Tuner: analyze dialogue sentiment to calibrate tone, speed, pitch & expression"
                      >
                        <Sparkles className="w-3 h-3 text-blue-400" />
                        AI Auto-Tune
                      </button>
                    </div>
                    <div className="flex flex-wrap gap-1">
                      {Object.entries(VOICE_TONE_PRESETS).map(([key, preset]) => {
                        const isActive =
                          Math.abs((voice.speedScale ?? 1) - preset.speedScale) < 0.05 &&
                          Math.abs((voice.pitchScale ?? 0) - preset.pitchScale) < 0.03;
                        return (
                          <button
                            key={key}
                            type="button"
                            onClick={() => {
                              patch({
                                speedScale: preset.speedScale,
                                pitchScale: preset.pitchScale,
                                intonationScale: preset.intonationScale,
                                volumeScale: preset.volumeScale,
                                expression: preset.expression,
                                anim: preset.anim !== 'none' ? preset.anim : voice.anim,
                              } as Partial<TimelineItem>);
                            }}
                            className={`px-2 py-1 rounded-md text-[10px] font-mono transition border ${
                              isActive
                                ? 'bg-blue-600/20 border-blue-500/50 text-blue-300'
                                : 'bg-[#14161a] border-[#22252a] text-[#808388] hover:text-[#c4c7c5] hover:border-[#32363e]'
                            }`}
                            title={preset.description}
                          >
                            {preset.name}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                  <SliderField
                    label="Speed"
                    value={voice.speedScale ?? 1}
                    min={0.5}
                    max={2}
                    step={0.01}
                    onChange={(value) => patch({ speedScale: value } as Partial<TimelineItem>)}
                  />
                  <SliderField
                    label="Pitch"
                    value={voice.pitchScale ?? 0}
                    min={-0.3}
                    max={0.3}
                    step={0.01}
                    onChange={(value) => patch({ pitchScale: value } as Partial<TimelineItem>)}
                  />
                  <SliderField
                    label="Volume"
                    value={voice.volumeScale ?? 1}
                    min={0}
                    max={2}
                    step={0.01}
                    onChange={(value) => patch({ volumeScale: value } as Partial<TimelineItem>)}
                  />
                  <NumberField
                    label="Fade in (s)"
                    value={voice.fadeIn ?? 0}
                    step={0.05}
                    min={0}
                    onChange={(value) => patch({ fadeIn: value } as Partial<TimelineItem>)}
                  />
                  <NumberField
                    label="Fade out (s)"
                    value={voice.fadeOut ?? 0}
                    step={0.05}
                    min={0}
                    onChange={(value) => patch({ fadeOut: value } as Partial<TimelineItem>)}
                  />
                  <SliderField
                    label="Intonation"
                    value={voice.intonationScale ?? 1}
                    min={0}
                    max={2}
                    step={0.01}
                    onChange={(value) => patch({ intonationScale: value } as Partial<TimelineItem>)}
                  />
                  <SliderField
                    label="Pause scale"
                    value={voice.pauseLengthScale ?? 1}
                    min={0.1}
                    max={3}
                    step={0.01}
                    onChange={(value) => patch({ pauseLengthScale: value } as Partial<TimelineItem>)}
                  />
                  <NumberField
                    label="Pre silence (s)"
                    value={voice.prePhonemeLength ?? 0.1}
                    step={0.01}
                    min={0}
                    max={3}
                    onChange={(value) => patch({ prePhonemeLength: value } as Partial<TimelineItem>)}
                  />
                  <NumberField
                    label="Post silence (s)"
                    value={voice.postPhonemeLength ?? 0.2}
                    step={0.01}
                    min={0}
                    max={3}
                    onChange={(value) => patch({ postPhonemeLength: value } as Partial<TimelineItem>)}
                  />
                  <NumberField
                    label="Tachie scale"
                    value={voice.scale ?? 1}
                    step={0.02}
                    min={0.1}
                    max={4}
                    onChange={(value) => patch({ scale: value } as Partial<TimelineItem>)}
                  />
                  <Field label="Sound effect">
                    <div className="flex items-center gap-1.5">
                      <select
                        value={voice.se || ''}
                        onChange={(e) => {
                          const val = e.target.value || undefined;
                          patch({ se: val } as Partial<TimelineItem>);
                          if (val) soundEffectManager.play(val);
                        }}
                        className={inputClass}
                      >
                        <option value="">(None)</option>
                        {SOUND_EFFECT_PRESETS.map((se) => (
                          <option key={se.id} value={se.id}>
                            {se.name} ({se.duration}s)
                          </option>
                        ))}
                      </select>
                      {voice.se && (
                        <button
                          type="button"
                          onClick={() => soundEffectManager.play(voice.se!)}
                          className="px-2 py-1.5 bg-[#202226] hover:bg-[#2c3035] text-[#8ab4f8] rounded-sm text-xs flex-shrink-0"
                          title="Play sound effect"
                        >
                          ▶
                        </button>
                      )}
                    </div>
                  </Field>
                  {voice.se ? (
                    <NumberField
                      label="SE offset (s)"
                      value={voice.seOffset ?? 0}
                      step={0.05}
                      onChange={(value) => patch({ seOffset: value } as Partial<TimelineItem>)}
                    />
                  ) : (
                    <label className="flex items-center gap-1.5 text-[11px] font-mono text-[#c4c7c5] self-end pb-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={Boolean(voice.flipH)}
                        onChange={(e) => patch({ flipH: e.target.checked } as Partial<TimelineItem>)}
                        className="accent-[#3b82f6]"
                      />
                      Flip tachie horizontally
                    </label>
                  )}
                  {voice.se && (
                    <label className="col-span-2 flex items-center gap-1.5 text-[11px] font-mono text-[#c4c7c5] pb-1 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={Boolean(voice.flipH)}
                        onChange={(e) => patch({ flipH: e.target.checked } as Partial<TimelineItem>)}
                        className="accent-[#3b82f6]"
                      />
                      Flip tachie horizontally
                    </label>
                  )}
                  <div className="col-span-2 flex items-center justify-between bg-[#101113] border border-[#242629] rounded-sm px-3 py-2">
                    <div className="text-[11px] font-mono text-[#8e918f] flex items-center gap-1.5">
                      <Volume2 className="w-3.5 h-3.5" />
                      {voice.audioBlobUrl
                        ? `Audio ready${voice.audioKey ? ` · cache ${voice.audioKey.slice(0, 8)}` : ''}`
                        : voice.isSynthesizing
                        ? 'Synthesizing...'
                        : 'Audio not generated'}
                    </div>
                    <button
                      type="button"
                      onClick={() => onSynthesize(voice.id)}
                      disabled={voice.isSynthesizing || !voice.text.trim()}
                      className="px-2 py-1 text-[11px] font-mono bg-[#13251c] border border-[#1d4d33] rounded-sm text-emerald-300 hover:text-emerald-200 flex items-center gap-1 disabled:opacity-40"
                    >
                      <Wand2 className="w-3 h-3" /> Re-synthesize
                    </button>
                  </div>
                </section>

                <section className="border-t border-[#242629] pt-4 space-y-2">
                  <div className="text-[10px] font-mono uppercase tracking-wider text-[#8e918f]">
                    Terminal overlay (optional)
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <Field label="Command">
                      <input
                        value={terminalCmd}
                        onChange={(e) => {
                          setTerminalCmd(e.target.value);
                          patch({
                            terminal: { cmd: e.target.value, output: terminalOutput },
                          } as Partial<TimelineItem>);
                        }}
                        className={`${inputClass} font-mono`}
                        placeholder="neofetch"
                      />
                    </Field>
                    <Field label="Output">
                      <input
                        value={terminalOutput}
                        onChange={(e) => {
                          setTerminalOutput(e.target.value);
                          patch({
                            terminal: { cmd: terminalCmd, output: e.target.value },
                          } as Partial<TimelineItem>);
                        }}
                        className={`${inputClass} font-mono`}
                        placeholder="Arch Linux x86_64"
                      />
                    </Field>
                  </div>
                  <p className="text-[10px] text-[#6f7276] font-mono">
                    Rendered above the tachie for the duration of this line.
                  </p>
                </section>
              </>
            );
          })()}

          {item.type === 'text' && (() => {
            const text = item as TextItem;
            const style = text.style;
            const patchStyle = (updates: Partial<SubtitleStyle>) =>
              patch({ style: { ...style, ...updates } } as Partial<TimelineItem>);
            return (
              <>
                <section className="border-t border-[#242629] pt-4 space-y-3">
                  <Field label="Text">
                    <textarea
                      value={text.text}
                      onChange={(e) => patch({ text: e.target.value } as Partial<TimelineItem>)}
                      rows={3}
                      className={`${inputClass} resize-y leading-relaxed`}
                    />
                  </Field>
                  <div className="grid grid-cols-2 gap-3">
                    <NumberField
                      label="X (%)"
                      value={text.xPercent ?? 50}
                      step={1}
                      min={0}
                      max={100}
                      onChange={(value) => patch({ xPercent: value } as Partial<TimelineItem>)}
                    />
                    <NumberField
                      label="Y (%)"
                      value={text.yPercent ?? 50}
                      step={1}
                      min={0}
                      max={100}
                      onChange={(value) => patch({ yPercent: value } as Partial<TimelineItem>)}
                    />
                    <NumberField
                      label="Width (%)"
                      value={text.widthPercent ?? 80}
                      step={1}
                      min={5}
                      max={100}
                      onChange={(value) => patch({ widthPercent: value } as Partial<TimelineItem>)}
                    />
                    <NumberField
                      label="Rotation (°)"
                      value={text.rotation ?? 0}
                      step={1}
                      onChange={(value) => patch({ rotation: value } as Partial<TimelineItem>)}
                    />
                    <SliderField
                      label="Opacity"
                      value={text.opacity ?? 1}
                      min={0}
                      max={1}
                      step={0.01}
                      onChange={(value) => patch({ opacity: value } as Partial<TimelineItem>)}
                    />
                    <Field label="Alignment">
                      <select
                        value={text.align || 'center'}
                        onChange={(e) => patch({ align: e.target.value } as Partial<TimelineItem>)}
                        className={inputClass}
                      >
                        <option value="left">left</option>
                        <option value="center">center</option>
                        <option value="right">right</option>
                      </select>
                    </Field>
                  </div>
                </section>

                <section className="border-t border-[#242629] pt-4 space-y-3">
                  <span className={labelClass}>Motion</span>
                  <div className="grid grid-cols-2 gap-3">
                    <NumberField
                      label="Fade in (s)"
                      value={text.fadeIn ?? 0}
                      step={0.05}
                      min={0}
                      onChange={(value) => patch({ fadeIn: value } as Partial<TimelineItem>)}
                    />
                    <NumberField
                      label="Fade out (s)"
                      value={text.fadeOut ?? 0}
                      step={0.05}
                      min={0}
                      onChange={(value) => patch({ fadeOut: value } as Partial<TimelineItem>)}
                    />
                    <Field label="In animation">
                      <select
                        value={text.animIn || 'none'}
                        onChange={(e) => {
                          const value = e.target.value as ItemAnimation;
                          patch({
                            animIn: value,
                            fadeIn: value === 'none' ? text.fadeIn : text.fadeIn || 0.35,
                          } as Partial<TimelineItem>);
                        }}
                        className={inputClass}
                      >
                        {ANIMATION_OPTIONS.map((option) => (
                          <option key={option.value} value={option.value}>
                            {option.label}
                          </option>
                        ))}
                      </select>
                    </Field>
                    <Field label="Out animation">
                      <select
                        value={text.animOut || 'none'}
                        onChange={(e) => {
                          const value = e.target.value as ItemAnimation;
                          patch({
                            animOut: value,
                            fadeOut: value === 'none' ? text.fadeOut : text.fadeOut || 0.35,
                          } as Partial<TimelineItem>);
                        }}
                        className={inputClass}
                      >
                        {ANIMATION_OPTIONS.map((option) => (
                          <option key={option.value} value={option.value}>
                            {option.label}
                          </option>
                        ))}
                      </select>
                    </Field>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <NumberField
                      label="Reveal (s/char)"
                      value={text.displayInterval ?? 0}
                      step={0.01}
                      min={0}
                      max={10}
                      onChange={(value) =>
                        patch({ displayInterval: Math.max(0, value) } as Partial<TimelineItem>)
                      }
                    />
                    <Field label="Reveal direction">
                      <select
                        value={text.displayDirection || 'from-first'}
                        onChange={(e) =>
                          patch({
                            displayDirection: e.target.value as TextItem['displayDirection'],
                          } as Partial<TimelineItem>)
                        }
                        className={inputClass}
                      >
                        <option value="from-first">from first</option>
                        <option value="from-last">from last</option>
                      </select>
                    </Field>
                    <NumberField
                      label="Hide (s/char)"
                      value={text.hideInterval ?? 0}
                      step={0.01}
                      min={0}
                      max={10}
                      onChange={(value) =>
                        patch({ hideInterval: Math.max(0, value) } as Partial<TimelineItem>)
                      }
                    />
                    <Field label="Hide direction">
                      <select
                        value={text.hideDirection || 'from-first'}
                        onChange={(e) =>
                          patch({
                            hideDirection: e.target.value as TextItem['hideDirection'],
                          } as Partial<TimelineItem>)
                        }
                        className={inputClass}
                      >
                        <option value="from-first">from first</option>
                        <option value="from-last">from last</option>
                      </select>
                    </Field>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <Field label="Per-char animation">
                      <select
                        value={text.charAnimation || 'none'}
                        onChange={(e) =>
                          patch({
                            charAnimation: e.target.value as TextItem['charAnimation'],
                          } as Partial<TimelineItem>)
                        }
                        className={inputClass}
                      >
                        <option value="none">none</option>
                        <option value="wave">wave (ゆらゆら)</option>
                        <option value="pop">pop (ぽこっ)</option>
                        <option value="bounce">bounce</option>
                      </select>
                    </Field>
                    {text.charAnimation && text.charAnimation !== 'none' && (
                      <>
                        <NumberField
                          label="Amplitude (px)"
                          value={text.charAnimationAmplitude ?? 4}
                          step={0.5}
                          min={0}
                          max={30}
                          onChange={(value) =>
                            patch({ charAnimationAmplitude: value } as Partial<TimelineItem>)
                          }
                        />
                        <NumberField
                          label="Speed"
                          value={text.charAnimationSpeed ?? 0.8}
                          step={0.05}
                          min={0.1}
                          max={4}
                          onChange={(value) =>
                            patch({ charAnimationSpeed: value } as Partial<TimelineItem>)
                          }
                        />
                        <NumberField
                          label="Delay (s/char)"
                          value={text.charAnimationDelay ?? 0.045}
                          step={0.005}
                          min={0}
                          max={0.5}
                          onChange={(value) =>
                            patch({ charAnimationDelay: value } as Partial<TimelineItem>)
                          }
                        />
                      </>
                    )}
                  </div>
                  <p className="text-[10px] text-[#6f7276] font-mono">
                    Character reveal / hide animation. 0 shows or hides instantly; 0.05 is a
                    readable typewriter pace. Hide runs backwards from the item end.
                  </p>
                  <p className="text-[10px] text-[#6f7276] font-mono">
                    Fade duration drives the enter/exit motion. Preview and export share this timing.
                  </p>
                </section>

                <section className="border-t border-[#242629] pt-4 space-y-3">
                  <div className="space-y-1.5">
                    <span className={labelClass}>Subtitle preset</span>
                    <div className="flex flex-wrap gap-1.5">
                      {SUBTITLE_PRESETS.map((preset) => (
                        <button
                          key={preset.id}
                          type="button"
                          onClick={() => patch({ style: { ...preset.style } } as Partial<TimelineItem>)}
                          className="px-2 py-1 text-[10px] font-mono bg-[#181a1d] border border-[#2a2c30] rounded-sm text-[#c4c7c5] hover:text-white hover:border-[#8ab4f8]/60"
                          title={`Apply ${preset.name} style`}
                        >
                          {preset.name}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                  <NumberField
                    label="Font size"
                    value={style.fontSize}
                    step={1}
                    min={8}
                    max={300}
                    onChange={(value) => patchStyle({ fontSize: value })}
                  />
                  <Field label="Font family">
                    <input
                      value={style.fontFamily}
                      onChange={(e) => patchStyle({ fontFamily: e.target.value })}
                      className={inputClass}
                    />
                  </Field>
                  <NumberField
                    label="Line height (×)"
                    value={style.lineHeight ?? 1.32}
                    step={0.05}
                    min={0.6}
                    max={3}
                    onChange={(value) => patchStyle({ lineHeight: value })}
                  />
                  <NumberField
                    label="Letter spacing (px)"
                    value={style.letterSpacing ?? 0}
                    step={0.5}
                    min={-20}
                    max={80}
                    onChange={(value) => patchStyle({ letterSpacing: value })}
                  />
                  <ColorField
                    label="Fill"
                    value={style.textColor}
                    onChange={(value) => patchStyle({ textColor: value })}
                  />
                  <ColorField
                    label="Inner stroke"
                    value={style.strokeColor}
                    onChange={(value) => patchStyle({ strokeColor: value })}
                  />
                  <NumberField
                    label="Inner stroke width"
                    value={style.strokeWidth}
                    step={1}
                    min={0}
                    max={40}
                    onChange={(value) => patchStyle({ strokeWidth: value })}
                  />
                  <ColorField
                    label="Outer stroke"
                    value={style.outerStrokeColor}
                    onChange={(value) => patchStyle({ outerStrokeColor: value })}
                  />
                  <NumberField
                    label="Outer stroke width"
                    value={style.outerStrokeWidth ?? 0}
                    step={1}
                    min={0}
                    max={60}
                    onChange={(value) => patchStyle({ outerStrokeWidth: value })}
                  />
                  <Field label="Background plate">
                    <select
                      value={style.bgStyle}
                      onChange={(e) =>
                        patchStyle({ bgStyle: e.target.value as SubtitleStyle['bgStyle'] })
                      }
                      className={inputClass}
                    >
                      <option value="none">none</option>
                      <option value="pill">pill</option>
                      <option value="banner">banner</option>
                    </select>
                  </Field>
                  <ColorField
                    label="Plate color"
                    value={style.bgColor || '#0c0d11'}
                    onChange={(value) => patchStyle({ bgColor: value })}
                  />
                  <Field label="Ruby display">
                    <select
                      value={style.rubyDisplay || 'above'}
                      onChange={(e) =>
                        patchStyle({
                          rubyDisplay: e.target.value as SubtitleStyle['rubyDisplay'],
                        })
                      }
                      className={inputClass}
                    >
                      <option value="above">above</option>
                      <option value="inline">inline</option>
                      <option value="hidden">hidden</option>
                    </select>
                  </Field>
                  <label className="flex items-center gap-1.5 text-[11px] font-mono text-[#c4c7c5] self-end pb-1.5 cursor-pointer col-span-2">
                    <input
                      type="checkbox"
                      checked={Boolean(style.hasShadow)}
                      onChange={(e) => patchStyle({ hasShadow: e.target.checked })}
                      className="accent-[#3b82f6]"
                    />
                    Drop shadow
                  </label>
                  <label className="flex items-center gap-1.5 text-[11px] font-mono text-[#c4c7c5] self-end pb-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={Boolean(style.italic)}
                      onChange={(e) => patchStyle({ italic: e.target.checked })}
                      className="accent-[#3b82f6]"
                    />
                    Italic
                  </label>
                  <label className="flex items-center gap-1.5 text-[11px] font-mono text-[#c4c7c5] self-end pb-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={Boolean(style.underline)}
                      onChange={(e) => patchStyle({ underline: e.target.checked })}
                      className="accent-[#3b82f6]"
                    />
                    Underline
                  </label>
                  <label className="flex items-center gap-1.5 text-[11px] font-mono text-[#c4c7c5] self-end pb-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={Boolean(style.strikethrough)}
                      onChange={(e) => patchStyle({ strikethrough: e.target.checked })}
                      className="accent-[#3b82f6]"
                    />
                    Strikethrough
                  </label>
                  <label className="flex items-center gap-1.5 text-[11px] font-mono text-[#c4c7c5] self-end pb-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={style.wordWrap !== false}
                      onChange={(e) => patchStyle({ wordWrap: e.target.checked })}
                      className="accent-[#3b82f6]"
                    />
                    Wrap long lines
                  </label>
                  <label className="flex items-center gap-1.5 text-[11px] font-mono text-[#c4c7c5] self-end pb-1.5 cursor-pointer col-span-2">
                    <input
                      type="checkbox"
                      checked={Boolean(style.vertical)}
                      onChange={(e) => patchStyle({ vertical: e.target.checked })}
                      className="accent-[#3b82f6]"
                    />
                    Vertical writing
                  </label>
                  </div>
                </section>
              </>
            );
          })()}

          {item.type === 'shape' && (() => {
            const shape = item as ShapeItem;
            return (
              <section className="border-t border-[#242629] pt-4 space-y-3">
                <div className="space-y-1.5">
                  <span className={labelClass}>Shape preset</span>
                  <div className="flex flex-wrap gap-1.5">
                    {SHAPE_PRESETS.map((preset) => (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() =>
                          patch(
                            shapePresetPatch(
                              shape,
                              preset,
                              projectWidth,
                              projectHeight
                            ) as Partial<TimelineItem>
                          )
                        }
                        className="px-2 py-1 text-[10px] font-mono bg-[#181a1d] border border-[#2a2c30] rounded-sm text-[#c4c7c5] hover:text-white hover:border-[#8ab4f8]/60"
                        title={`Apply ${preset.name} shape preset`}
                      >
                        {preset.name}
                      </button>
                    ))}
                  </div>
                </div>
                <Field label="Shape">
                  <select
                    value={shape.shape}
                    onChange={(e) =>
                      patch({ shape: e.target.value as ShapeItem['shape'] } as Partial<TimelineItem>)
                    }
                    className={inputClass}
                  >
                    <option value="rectangle">Rectangle</option>
                    <option value="ellipse">Ellipse</option>
                    <option value="triangle">Triangle</option>
                    <option value="arrow">Arrow</option>
                    <option value="line">Line</option>
                    <option value="star">Star</option>
                    <option value="speech">Speech bubble</option>
                    <option value="burst">Focus burst</option>
                  </select>
                </Field>
                <div className="grid grid-cols-2 gap-3">
                  <NumberField
                    label="X (px)"
                    value={shape.x}
                    step={1}
                    onChange={(value) => patch({ x: value } as Partial<TimelineItem>)}
                  />
                  <NumberField
                    label="Y (px)"
                    value={shape.y}
                    step={1}
                    onChange={(value) => patch({ y: value } as Partial<TimelineItem>)}
                  />
                  <NumberField
                    label="Width (px)"
                    value={shape.width}
                    step={1}
                    min={1}
                    onChange={(value) => patch({ width: value } as Partial<TimelineItem>)}
                  />
                  <NumberField
                    label="Height (px)"
                    value={shape.height}
                    step={1}
                    min={1}
                    onChange={(value) => patch({ height: value } as Partial<TimelineItem>)}
                  />
                  <NumberField
                    label="Corner radius (px)"
                    value={shape.cornerRadius ?? 0}
                    step={1}
                    min={0}
                    onChange={(value) => patch({ cornerRadius: value } as Partial<TimelineItem>)}
                  />
                  <NumberField
                    label="Stroke width (px)"
                    value={shape.strokeWidth ?? 0}
                    step={1}
                    min={0}
                    onChange={(value) => patch({ strokeWidth: value } as Partial<TimelineItem>)}
                  />
                  <NumberField
                    label="Rotation (°)"
                    value={shape.rotation ?? 0}
                    step={1}
                    onChange={(value) => patch({ rotation: value } as Partial<TimelineItem>)}
                  />
                  <SliderField
                    label="Opacity"
                    value={shape.opacity ?? 1}
                    min={0}
                    max={1}
                    step={0.01}
                    onChange={(value) => patch({ opacity: value } as Partial<TimelineItem>)}
                  />
                </div>
                <div className="grid grid-cols-1 gap-3">
                  <ColorField
                    label="Fill colour"
                    value={shape.fillColor ?? ''}
                    onChange={(value) => patch({ fillColor: value } as Partial<TimelineItem>)}
                  />
                  <ColorField
                    label="Stroke colour"
                    value={shape.strokeColor ?? ''}
                    onChange={(value) => patch({ strokeColor: value } as Partial<TimelineItem>)}
                  />
                </div>
                <div className="border-t border-[#242629] pt-4 space-y-3">
                  <span className={labelClass}>Motion</span>
                  <div className="grid grid-cols-2 gap-3">
                    <NumberField
                      label="Fade in (s)"
                      value={shape.fadeIn ?? 0}
                      step={0.05}
                      min={0}
                      onChange={(value) => patch({ fadeIn: value } as Partial<TimelineItem>)}
                    />
                    <NumberField
                      label="Fade out (s)"
                      value={shape.fadeOut ?? 0}
                      step={0.05}
                      min={0}
                      onChange={(value) => patch({ fadeOut: value } as Partial<TimelineItem>)}
                    />
                    <Field label="In animation">
                      <select
                        value={shape.animIn || 'none'}
                        onChange={(e) => {
                          const value = e.target.value as ItemAnimation;
                          patch({
                            animIn: value,
                            fadeIn: value === 'none' ? shape.fadeIn : shape.fadeIn || 0.35,
                          } as Partial<TimelineItem>);
                        }}
                        className={inputClass}
                      >
                        {ANIMATION_OPTIONS.map((option) => (
                          <option key={option.value} value={option.value}>
                            {option.label}
                          </option>
                        ))}
                      </select>
                    </Field>
                    <Field label="Out animation">
                      <select
                        value={shape.animOut || 'none'}
                        onChange={(e) => {
                          const value = e.target.value as ItemAnimation;
                          patch({
                            animOut: value,
                            fadeOut: value === 'none' ? shape.fadeOut : shape.fadeOut || 0.35,
                          } as Partial<TimelineItem>);
                        }}
                        className={inputClass}
                      >
                        {ANIMATION_OPTIONS.map((option) => (
                          <option key={option.value} value={option.value}>
                            {option.label}
                          </option>
                        ))}
                      </select>
                    </Field>
                  </div>
                </div>
              </section>
            );
          })()}

          {item.type === 'image' && (() => {
            const image = item as ImageItem;
            return (
              <section className="border-t border-[#242629] pt-4 space-y-3">
                <Field label="Source">
                  <div className="flex gap-2">
                    <input
                      value={image.src}
                      onChange={(e) => patch({ src: e.target.value } as Partial<TimelineItem>)}
                      className={`${inputClass} font-mono`}
                    />
                    <button
                      type="button"
                      onClick={() => pickSource('image')}
                      className="px-2 bg-[#181a1d] border border-[#2a2c30] rounded-sm text-[#c4c7c5]"
                    >
                      <FolderOpen className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </Field>
                {image.src && (
                  <div className="bg-[#0b0c0e] border border-[#242629] rounded-sm flex items-center justify-center p-2 h-32 overflow-hidden">
                    <img
                      src={toAssetUrl(image.src)}
                      alt={image.name}
                      className="max-h-full max-w-full object-contain"
                    />
                  </div>
                )}
                <div className="space-y-1">
                  <div className="flex items-center gap-1.5">
                    <span className="text-[10px] font-mono text-[#8e918f] mr-auto">B-roll motion</span>
                    <button
                      type="button"
                      onClick={() =>
                        patch({
                          keyframes: [
                            { id: 'kb_start', time: 0, scale: 1, easing: 'linear' },
                            { id: 'kb_end', time: Number(image.duration.toFixed(2)), scale: 1.12 },
                          ],
                        } as Partial<TimelineItem>)
                      }
                      className="px-2 py-1 text-[11px] font-mono bg-[#181a1d] hover:bg-[#242629] border border-[#2a2c30] rounded-sm text-[#c4c7c5]"
                      title="Explainer-style Ken Burns: slowly zoom into the photo over the whole clip"
                    >
                      Zoom in
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        patch({
                          keyframes: [
                            { id: 'kb_start', time: 0, scale: 1.12, easing: 'linear' },
                            { id: 'kb_end', time: Number(image.duration.toFixed(2)), scale: 1 },
                          ],
                        } as Partial<TimelineItem>)
                      }
                      className="px-2 py-1 text-[11px] font-mono bg-[#181a1d] hover:bg-[#242629] border border-[#2a2c30] rounded-sm text-[#c4c7c5]"
                      title="Explainer-style Ken Burns: slowly zoom out of the photo over the whole clip"
                    >
                      Zoom out
                    </button>
                  </div>
                  <p className="text-[10px] text-[#6f7276] font-mono">
                    Documentary-style drift over the whole clip. Fine-tune the keys in Keyframes below.
                  </p>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <NumberField
                    label="X (px)"
                    value={image.x}
                    step={1}
                    onChange={(value) => patch({ x: value } as Partial<TimelineItem>)}
                  />
                  <NumberField
                    label="Y (px)"
                    value={image.y}
                    step={1}
                    onChange={(value) => patch({ y: value } as Partial<TimelineItem>)}
                  />
                  <NumberField
                    label="Width (px)"
                    value={image.width}
                    step={1}
                    min={1}
                    onChange={(value) => patch({ width: value } as Partial<TimelineItem>)}
                  />
                  <NumberField
                    label="Height (px)"
                    value={image.height}
                    step={1}
                    min={1}
                    onChange={(value) => patch({ height: value } as Partial<TimelineItem>)}
                  />
                  <NumberField
                    label="Rotation (°)"
                    value={image.rotation ?? 0}
                    step={1}
                    onChange={(value) => patch({ rotation: value } as Partial<TimelineItem>)}
                  />
                  <SliderField
                    label="Opacity"
                    value={image.opacity ?? 1}
                    min={0}
                    max={1}
                    step={0.01}
                    onChange={(value) => patch({ opacity: value } as Partial<TimelineItem>)}
                  />
                  <label className="flex items-center gap-1.5 text-[11px] font-mono text-[#c4c7c5] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={Boolean(image.flipH)}
                      onChange={(e) => patch({ flipH: e.target.checked } as Partial<TimelineItem>)}
                      className="accent-[#3b82f6]"
                    />
                    Flip horizontally
                  </label>
                </div>
                <div className="border-t border-[#242629] pt-4 space-y-3">
                  <span className={labelClass}>Motion</span>
                  <div className="grid grid-cols-2 gap-3">
                    <NumberField
                      label="Fade in (s)"
                      value={image.fadeIn ?? 0}
                      step={0.05}
                      min={0}
                      onChange={(value) => patch({ fadeIn: value } as Partial<TimelineItem>)}
                    />
                    <NumberField
                      label="Fade out (s)"
                      value={image.fadeOut ?? 0}
                      step={0.05}
                      min={0}
                      onChange={(value) => patch({ fadeOut: value } as Partial<TimelineItem>)}
                    />
                    <Field label="In animation">
                      <select
                        value={image.animIn || 'none'}
                        onChange={(e) => {
                          const value = e.target.value as ItemAnimation;
                          patch({
                            animIn: value,
                            fadeIn: value === 'none' ? image.fadeIn : image.fadeIn || 0.35,
                          } as Partial<TimelineItem>);
                        }}
                        className={inputClass}
                      >
                        {ANIMATION_OPTIONS.map((option) => (
                          <option key={option.value} value={option.value}>
                            {option.label}
                          </option>
                        ))}
                      </select>
                    </Field>
                    <Field label="Out animation">
                      <select
                        value={image.animOut || 'none'}
                        onChange={(e) => {
                          const value = e.target.value as ItemAnimation;
                          patch({
                            animOut: value,
                            fadeOut: value === 'none' ? image.fadeOut : image.fadeOut || 0.35,
                          } as Partial<TimelineItem>);
                        }}
                        className={inputClass}
                      >
                        {ANIMATION_OPTIONS.map((option) => (
                          <option key={option.value} value={option.value}>
                            {option.label}
                          </option>
                        ))}
                      </select>
                    </Field>
                  </div>
                </div>
              </section>
            );
          })()}

          {(item.type === 'text' || item.type === 'image' || item.type === 'shape' || item.type === 'voice') && (
            <KeyframeSection
              item={item as TextItem | ImageItem | ShapeItem | VoiceItem}
              currentTime={currentTime}
              onUpdate={onUpdate}
              onSeek={onSeek}
            />
          )}

          {(item.type === 'text' || item.type === 'image' || item.type === 'shape') && (
            <EffectsSection
              item={item as TextItem | ImageItem | ShapeItem}
              onUpdate={onUpdate}
            />
          )}

          {item.type === 'audio' && (() => {
            const audio = item as AudioItem;
            return (
              <section className="border-t border-[#242629] pt-4 space-y-3">
                <Field label="Preset sound effect">
                  <div className="flex gap-2">
                    <select
                      value={audio.src.startsWith('se:') ? audio.src.slice(3) : ''}
                      onChange={(e) => {
                        const val = e.target.value;
                        if (val) {
                          patch({
                            src: `se:${val}`,
                            name: `SE: ${val}`,
                          } as Partial<TimelineItem>);
                          soundEffectManager.play(val);
                        }
                      }}
                      className={inputClass}
                    >
                      <option value="">(Custom audio file)</option>
                      {SOUND_EFFECT_PRESETS.map((se) => (
                        <option key={se.id} value={se.id}>
                          {se.icon} {se.name}
                        </option>
                      ))}
                    </select>
                    {audio.src.startsWith('se:') && (
                      <button
                        type="button"
                        onClick={() => soundEffectManager.play(audio.src.slice(3))}
                        className="px-2 bg-[#202226] hover:bg-[#2c3035] text-[#8ab4f8] rounded-sm text-xs flex-shrink-0"
                        title="Play preset"
                      >
                        ▶
                      </button>
                    )}
                  </div>
                </Field>
                <Field label="Source file">
                  <div className="flex gap-2">
                    <input
                      value={audio.src}
                      onChange={(e) => patch({ src: e.target.value } as Partial<TimelineItem>)}
                      className={`${inputClass} font-mono`}
                    />
                    <button
                      type="button"
                      onClick={() => pickSource('audio')}
                      className="px-2 bg-[#181a1d] border border-[#2a2c30] rounded-sm text-[#c4c7c5]"
                    >
                      <FolderOpen className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </Field>
                <div className="grid grid-cols-2 gap-3">
                  <SliderField
                    label="Volume"
                    value={audio.volume}
                    min={0}
                    max={2}
                    step={0.01}
                    onChange={(value) => patch({ volume: value } as Partial<TimelineItem>)}
                  />
                  <NumberField
                    label="Speed (×)"
                    value={audio.speed ?? 1}
                    step={0.05}
                    min={0.25}
                    max={4}
                    onChange={(value) =>
                      patch({
                        speed: Math.max(0.25, Math.min(4, value)),
                      } as Partial<TimelineItem>)
                    }
                  />
                  <NumberField
                    label="Source offset (s)"
                    value={audio.offset ?? 0}
                    step={0.01}
                    min={0}
                    onChange={(value) => patch({ offset: value } as Partial<TimelineItem>)}
                  />
                  <NumberField
                    label="Fade in (s)"
                    value={audio.fadeIn ?? 0}
                    step={0.05}
                    min={0}
                    onChange={(value) => patch({ fadeIn: value } as Partial<TimelineItem>)}
                  />
                  <NumberField
                    label="Fade out (s)"
                    value={audio.fadeOut ?? 0}
                    step={0.05}
                    min={0}
                    onChange={(value) => patch({ fadeOut: value } as Partial<TimelineItem>)}
                  />
                  <label className="flex items-center gap-1.5 text-[11px] font-mono text-[#c4c7c5] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={Boolean(audio.loop)}
                      onChange={(e) => patch({ loop: e.target.checked } as Partial<TimelineItem>)}
                      className="accent-[#3b82f6]"
                    />
                    Loop
                  </label>
                  <label className="flex items-center gap-1.5 text-[11px] font-mono text-[#c4c7c5] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={Boolean(audio.isBgm)}
                      onChange={(e) => patch({ isBgm: e.target.checked } as Partial<TimelineItem>)}
                      className="accent-[#3b82f6]"
                    />
                    BGM
                  </label>
                </div>
              </section>
            );
          })()}

          {item.type === 'video' && (
            <section className="border-t border-[#242629] pt-4 grid grid-cols-2 gap-3">
              <Field label="Source" className="col-span-2">
                <input
                  value={item.src}
                  onChange={(e) => patch({ src: e.target.value } as Partial<TimelineItem>)}
                  className={`${inputClass} font-mono`}
                />
              </Field>
              <SliderField
                label="Volume"
                value={item.volume}
                min={0}
                max={2}
                step={0.01}
                onChange={(value) => patch({ volume: value } as Partial<TimelineItem>)}
              />
              <NumberField
                label="Source offset (s)"
                value={item.offsetTime}
                step={0.01}
                min={0}
                onChange={(value) => patch({ offsetTime: value } as Partial<TimelineItem>)}
              />
            </section>
          )}
        </div>

        <div className="px-4 py-3 border-t border-[#242629] flex items-center justify-between flex-shrink-0">
          <span className="text-[10px] font-mono text-[#6f7276]">
            {item.type} · layer {item.layer} · {item.duration.toFixed(2)}s
          </span>
          <button
            type="button"
            onClick={onClose}
            className="px-3 py-1.5 text-xs text-[#c4c7c5] hover:text-white border border-[#2a2c30] rounded-sm hover:bg-[#1e2023]"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
};
