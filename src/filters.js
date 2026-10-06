// Adjustment sliders. Every value is 0 when neutral unless a default says otherwise.
const SLIDERS = [
  { id: 'smooth',   label: 'Skin smoothing', min: 0,  max: 1, step: 0.01 },
  { id: 'glow',     label: 'Soft glow',      min: 0,  max: 1, step: 0.01 },
  { id: 'bright',   label: 'Brightness',     min: -1, max: 1, step: 0.01 },
  { id: 'contrast', label: 'Contrast',       min: -1, max: 1, step: 0.01 },
  { id: 'sat',      label: 'Saturation',     min: -1, max: 1, step: 0.01 },
  { id: 'warmth',   label: 'Warmth',         min: -1, max: 1, step: 0.01 },
  { id: 'tint',     label: 'Tint (green ↔ pink)', min: -1, max: 1, step: 0.01 },
  { id: 'fade',     label: 'Fade / matte',   min: 0,  max: 1, step: 0.01 },
  { id: 'sharpen',  label: 'Sharpen',        min: 0,  max: 1, step: 0.01 },
  { id: 'vignette', label: 'Vignette',       min: 0,  max: 1, step: 0.01 },
  { id: 'grain',    label: 'Film grain',     min: 0,  max: 1, step: 0.01 },
  { id: 'mono',     label: 'Black & white',  min: 0,  max: 1, step: 0.01 },
  { id: 'split',    label: 'Color toning',   min: 0,  max: 1, step: 0.01 },
];

const NEUTRAL = Object.fromEntries(SLIDERS.map(s => [s.id, 0]));

// hi / sh are the highlight and shadow toning colors used by the "Color toning" slider.
const PRESETS = [
  { name: 'Original',    v: {} },
  { name: 'Natural Glam', v: { smooth: 0.45, bright: 0.08, contrast: 0.05, sat: 0.05, warmth: 0.08, sharpen: 0.15 } },
  { name: 'Soft Skin',   v: { smooth: 0.8, glow: 0.15, bright: 0.1, warmth: 0.05, tint: 0.05 } },
  { name: 'Glow',        v: { smooth: 0.55, glow: 0.45, bright: 0.12, contrast: -0.05, warmth: 0.1, vignette: 0.15 } },
  { name: 'Golden Hour', v: { smooth: 0.4, glow: 0.25, bright: 0.05, contrast: 0.1, sat: 0.15, warmth: 0.45, vignette: 0.25, split: 0.35, hi: [1.0, 0.82, 0.55], sh: [0.55, 0.3, 0.25] } },
  { name: 'Bronze',      v: { smooth: 0.45, bright: 0.02, contrast: 0.2, sat: 0.1, warmth: 0.3, sharpen: 0.2, vignette: 0.3 } },
  { name: 'Peach',       v: { smooth: 0.55, glow: 0.2, bright: 0.12, sat: -0.05, warmth: 0.18, tint: 0.2, fade: 0.15 } },
  { name: 'Pink Dream',  v: { smooth: 0.6, glow: 0.35, bright: 0.15, contrast: -0.1, tint: 0.35, fade: 0.2, split: 0.3, hi: [1.0, 0.8, 0.9], sh: [0.5, 0.3, 0.5] } },
  { name: 'Clean Bright', v: { smooth: 0.35, bright: 0.22, contrast: 0.08, sat: 0.08, warmth: -0.05, sharpen: 0.2 } },
  { name: 'Cool Tone',   v: { smooth: 0.35, bright: 0.05, contrast: 0.12, sat: -0.05, warmth: -0.35, split: 0.25, hi: [0.85, 0.95, 1.0], sh: [0.2, 0.3, 0.45] } },
  { name: 'Moody',       v: { smooth: 0.3, bright: -0.12, contrast: 0.3, sat: -0.25, warmth: 0.05, vignette: 0.55, fade: 0.1 } },
  { name: 'Vintage',     v: { smooth: 0.3, contrast: -0.05, sat: -0.25, warmth: 0.3, fade: 0.35, vignette: 0.4, grain: 0.35, split: 0.4, hi: [1.0, 0.9, 0.7], sh: [0.3, 0.35, 0.45] } },
  { name: 'Film',        v: { smooth: 0.25, contrast: 0.1, sat: -0.1, warmth: 0.12, fade: 0.2, grain: 0.45, vignette: 0.2, split: 0.3, hi: [1.0, 0.95, 0.85], sh: [0.15, 0.3, 0.35] } },
  { name: 'Matte',       v: { smooth: 0.4, bright: 0.05, contrast: -0.15, sat: -0.15, fade: 0.45 } },
  { name: 'B&W',         v: { smooth: 0.4, contrast: 0.15, mono: 1 } },
  { name: 'Noir',        v: { smooth: 0.3, bright: -0.05, contrast: 0.5, mono: 1, vignette: 0.6, grain: 0.3 } },
  { name: 'Soft B&W',    v: { smooth: 0.6, glow: 0.4, bright: 0.1, contrast: -0.1, mono: 1, fade: 0.15 } },
];

function presetValues(p) {
  return Object.assign({}, NEUTRAL, { hi: [1, 0.9, 0.8], sh: [0.3, 0.3, 0.4] }, p.v);
}
