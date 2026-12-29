import type { Texture } from 'pixi.js';
import type { SpatialGrid } from './spatial.ts';

export interface Vec2 {
  x: number;
  y: number;
}

export interface Bounds {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export type RegionKind = 'meadow' | 'woods' | 'marsh' | 'scrubland';

export interface BiomeWeights {
  meadow: number;
  woods: number;
  marsh: number;
  scrubland: number;
}

export interface DirtPath {
  points: Vec2[];
  width: number;
}

export type PropType =
  | 'tree'
  | 'bush'
  | 'plant'
  | 'stone'
  | 'pebble'
  | 'reed'
  | 'lily'
  | 'flower'
  | 'stump'
  | 'mushroom';

export interface Prop {
  type: PropType;
  x: number;
  y: number;
  scale: number;
  variant: number;
  phase: number;
  swaySpeed: number;
}

export interface RiverEdgePoint extends Vec2 {
  nx: number;
  ny: number;
}

export interface River {
  ring: Vec2[];
  left: Vec2[];
  right: Vec2[];
  edge: RiverEdgePoint[];
  center: Vec2[];
  path: Path2D;
}

export interface WaterMask {
  w: number;
  h: number;
  at(x: number, y: number): boolean;
}

export interface World {
  W: number;
  H: number;
  river: River;
  mask: WaterMask;
  props: Prop[];
  start: Vec2;
  solidGrid?: SpatialGrid<Prop>;
  lanterns?: Vec2[];
  paths?: DirtPath[];
  regionAt?: (x: number, y: number) => RegionKind;
  biomeWeightsAt?: (x: number, y: number) => BiomeWeights;
}

export type SparkleKind = 'arc' | 'curl' | 'double' | 'glint';

export interface Sparkle {
  i0: number;
  u: number;
  flow: number;
  bob: number;
  bobSpeed: number;
  kind: SparkleKind;
  len: number;
  r: number;
  turn: number;
  dir: 1 | -1;
  tilt: number;
  phase: number;
  speed: number;
}

export type FlotsamKind = 'leaf' | 'petal';

export interface Flotsam {
  i0: number;
  u: number;
  flow: number;
  bob: number;
  bobSpeed: number;
  kind: FlotsamKind;
  size: number;
  spin: number;
  spinSpeed: number;
  dir: 1 | -1;
  color: number;
  phase: number;
}

export interface Ripple {
  i: number;
  u: number;
  age: number;
  life: number;
  size: number;
  drift: number;
}

export interface Mote {
  x: number;
  y: number;
  r: number;
  phase: number;
  speed: number;
  drift: number;
}

export interface SpriteFrame {
  texture: Texture;
  w: number;
  h: number;
  flip: boolean;
}

export type SpriteAtlas = Record<PropType, SpriteFrame[]>;
