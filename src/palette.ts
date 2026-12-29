// Palette lifted by eye from ref-game-art.jpg: muted, papery, low contrast.
// Saturation stays low and values stay light — the "ink and wash" feel.

export const PAL = {
  ink: '#3c342a',
  inkSoft: '#5c5344',
  paper: '#eae4d2',

  grass: {
    base: '#c6d183',
    light: '#d8e09a',
    dark: '#adba63',
    deep: '#93a44f',
    tuft: '#7f9042',
    tuftLight: '#dfe6a2',
  },

  dirt: {
    base: '#cbb994',
    light: '#d7c8a6',
    dark: '#b49f77',
    edge: '#9f9468',
  },

  moss: {
    base: '#889b4e',
    dark: '#728540',
    humus: '#8b7e59',
  },

  scrub: {
    base: '#cfc88c',
    light: '#ded7a2',
    dark: '#b7ae74',
    sand: '#d9cca2',
  },

  marsh: {
    base: '#a7ba72',
    dark: '#889f58',
    light: '#bccb88',
  },

  water: {
    base: '#98c6b8',    // muted sea-green (Wytchwood-inspired, warmed to blend with the meadow)
    deep: '#79ab9d',    // deeper teal for pools
    mid: '#8cbbae',     // mid tone for painted bands
    light: '#d8eee6',   // pale foam / ripple ink
    glint: '#eef8f3',   // brightest ripple highlight
    shade: '#6f9f92',   // bank-side shadow
    weed: '#6f8f63',    // floating weed / submerged plant tint
  },

  stone: {
    light: '#cdc6b6',
    base: '#b3ab9c',
    dark: '#918878',
  },

  leaf: {
    base: '#8fae52',
    light: '#a8c266',
    dark: '#6f8d3c',
    deep: '#59732e',
  },

  wood: {
    base: '#a8835d',
    dark: '#86633f',
    light: '#bf9b73',
  },

  bloom: {
    white: '#f6f1e2',
    pink: '#efc0ca',
    gold: '#e9cf72',
  },
} as const;

export function hexInt(hex: string): number {
  return parseInt(hex.slice(1), 16);
}

export const PAL_INT = {
  ink: hexInt(PAL.ink),
  inkSoft: hexInt(PAL.inkSoft),
  paper: hexInt(PAL.paper),

  grass: {
    base: hexInt(PAL.grass.base),
    light: hexInt(PAL.grass.light),
    dark: hexInt(PAL.grass.dark),
    deep: hexInt(PAL.grass.deep),
    tuft: hexInt(PAL.grass.tuft),
    tuftLight: hexInt(PAL.grass.tuftLight),
  },

  dirt: {
    base: hexInt(PAL.dirt.base),
    light: hexInt(PAL.dirt.light),
    dark: hexInt(PAL.dirt.dark),
    edge: hexInt(PAL.dirt.edge),
  },

  moss: {
    base: hexInt(PAL.moss.base),
    dark: hexInt(PAL.moss.dark),
    humus: hexInt(PAL.moss.humus),
  },

  scrub: {
    base: hexInt(PAL.scrub.base),
    light: hexInt(PAL.scrub.light),
    dark: hexInt(PAL.scrub.dark),
    sand: hexInt(PAL.scrub.sand),
  },

  marsh: {
    base: hexInt(PAL.marsh.base),
    dark: hexInt(PAL.marsh.dark),
    light: hexInt(PAL.marsh.light),
  },

  water: {
    base: hexInt(PAL.water.base),
    deep: hexInt(PAL.water.deep),
    mid: hexInt(PAL.water.mid),
    light: hexInt(PAL.water.light),
    glint: hexInt(PAL.water.glint),
    shade: hexInt(PAL.water.shade),
    weed: hexInt(PAL.water.weed),
  },

  stone: {
    light: hexInt(PAL.stone.light),
    base: hexInt(PAL.stone.base),
    dark: hexInt(PAL.stone.dark),
  },

  leaf: {
    base: hexInt(PAL.leaf.base),
    light: hexInt(PAL.leaf.light),
    dark: hexInt(PAL.leaf.dark),
    deep: hexInt(PAL.leaf.deep),
  },

  wood: {
    base: hexInt(PAL.wood.base),
    dark: hexInt(PAL.wood.dark),
    light: hexInt(PAL.wood.light),
  },

  bloom: {
    white: hexInt(PAL.bloom.white),
    pink: hexInt(PAL.bloom.pink),
    gold: hexInt(PAL.bloom.gold),
  },
} as const;
