import { Filter, GlProgram, Texture, defaultFilterVert } from 'pixi.js';
import { clamp, lerp } from './rng.ts';
import type { TimeLighting } from './timecycle.ts';

const fragment = /* glsl */ `
in vec2 vTextureCoord;
out vec4 finalColor;

uniform sampler2D uTexture;
uniform sampler2D uGrain;
uniform highp vec4 uInputSize;
uniform highp vec4 uInputClamp;
uniform float uInvGrainSize;
uniform float uGrainAlpha;
uniform vec3 uTintColor;
uniform vec3 uShadowTint;
uniform float uSaturation;
uniform vec3 uVignetteColor;
uniform float uVignetteStrength;
uniform highp vec2 uViewportCenter;
uniform float uVignetteR0;
uniform float uVignetteInvSpan;

float overlayCh(float base, float blend) {
  return base < 0.5
    ? (2.0 * base * blend)
    : (1.0 - 2.0 * (1.0 - base) * (1.0 - blend));
}

void main() {
  vec2 uv = clamp(vTextureCoord, uInputClamp.xy, uInputClamp.zw);
  vec4 src = texture(uTexture, uv);
  vec2 screenPx = uv * uInputSize.xy;

  vec3 grain = texture(uGrain, fract(screenPx * uInvGrainSize)).rgb;
  vec3 overlaid = vec3(
    overlayCh(src.r, grain.r),
    overlayCh(src.g, grain.g),
    overlayCh(src.b, grain.b)
  );
  vec3 col = mix(src.rgb, overlaid, uGrainAlpha);

  float luma = dot(col, vec3(0.299, 0.587, 0.114));
  col = mix(vec3(luma), col, uSaturation);

  // Subtle shadow-weighted color grade so night/evening feel painterly rather than flat.
  float shadowWeight = clamp((1.0 - luma) * 0.42, 0.0, 0.42);
  col = mix(col, col * uShadowTint * 2.2, shadowWeight);
  col *= uTintColor;

  float dist = length(screenPx - uViewportCenter);
  float vig = clamp((dist - uVignetteR0) * uVignetteInvSpan, 0.0, 1.0) * uVignetteStrength;
  col = mix(col, uVignetteColor, vig);

  finalColor = vec4(col, src.a);
}
`;

export class PostProcessFilter extends Filter {
  constructor(grainTexture: Texture, viewW: number, viewH: number) {
    const glProgram = GlProgram.from({
      vertex: defaultFilterVert,
      fragment,
      name: 'mosslight-postprocess',
    });

    const r0 = Math.min(viewW, viewH) * 0.25;
    const r1 = Math.max(viewW, viewH) * 0.78;

    super({
      glProgram,
      resolution: 'inherit',
      antialias: 'off',
      resources: {
        uGrain: grainTexture.source,
        postUniforms: {
          uInvGrainSize: { value: 1 / (grainTexture.width || 512), type: 'f32' },
          uGrainAlpha: { value: 0.13, type: 'f32' },
          uTintColor: { value: [1, 1, 1], type: 'vec3<f32>' },
          uShadowTint: { value: [0.25, 0.22, 0.18], type: 'vec3<f32>' },
          uSaturation: { value: 1.0, type: 'f32' },
          uVignetteColor: { value: [60 / 255, 52 / 255, 42 / 255], type: 'vec3<f32>' },
          uVignetteStrength: { value: 0.22, type: 'f32' },
          uViewportCenter: { value: [viewW * 0.5, viewH * 0.5], type: 'vec2<f32>' },
          uVignetteR0: { value: r0, type: 'f32' },
          uVignetteInvSpan: { value: 1 / Math.max(r1 - r0, 1), type: 'f32' },
        },
      },
    });
  }

  setViewport(w: number, h: number): void {
    const u = this.resources.postUniforms.uniforms;
    const r0 = Math.min(w, h) * 0.25;
    const r1 = Math.max(w, h) * 0.78;
    u.uViewportCenter[0] = w * 0.5;
    u.uViewportCenter[1] = h * 0.5;
    u.uVignetteR0 = r0;
    u.uVignetteInvSpan = 1 / Math.max(r1 - r0, 1);
  }

  setTimeLighting(lighting: TimeLighting, chillFactor = 0, releaseGlow = 0): void {
    const chill = clamp(chillFactor, 0, 1);
    const rel = clamp(releaseGlow, 0, 1);
    const warmBlend = 0.06 * chill + 0.09 * rel;
    const brightness = lighting.brightness;
    const u = this.resources.postUniforms.uniforms;
    u.uTintColor[0] = lerp(lighting.tintColor[0], 1.03, warmBlend) * brightness;
    u.uTintColor[1] = lerp(lighting.tintColor[1], 0.99, warmBlend) * brightness;
    u.uTintColor[2] = lerp(lighting.tintColor[2], 0.92, warmBlend) * brightness;
    u.uShadowTint[0] = lighting.shadowTint[0];
    u.uShadowTint[1] = lighting.shadowTint[1];
    u.uShadowTint[2] = lighting.shadowTint[2];
    u.uSaturation = lighting.saturation + 0.08 * rel;
    u.uVignetteColor[0] = lighting.vignetteColor[0];
    u.uVignetteColor[1] = lighting.vignetteColor[1];
    u.uVignetteColor[2] = lighting.vignetteColor[2];
    u.uVignetteStrength = Math.min(0.55, lighting.vignetteStrength + 0.085 * chill + 0.14 * rel);
  }
}
