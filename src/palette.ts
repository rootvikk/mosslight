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
