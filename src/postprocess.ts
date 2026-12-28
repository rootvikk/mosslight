import { Filter, GlProgram, Texture, defaultFilterVert } from 'pixi.js';
import { clamp, lerp } from './rng.ts';
import type { TimeLighting } from './timecycle.ts';

const fragment = /* glsl */ `
in vec2 vTextureCoord;
out vec4 finalColor;

uniform sampler2D uTexture;
uniform sampler2D uGrain;
uniform highp vec4 uInputSize;
uniform highp vec2 uViewport;
uniform float uGrainSize;
uniform float uGrainAlpha;
uniform vec3 uTintColor;
uniform vec3 uShadowTint;
uniform float uBrightness;
uniform float uSaturation;
uniform vec3 uVignetteColor;
uniform float uVignetteStrength;

float overlayCh(float base, float blend) {
  return base < 0.5
    ? (2.0 * base * blend)
    : (1.0 - 2.0 * (1.0 - base) * (1.0 - blend));
}

void main() {
  vec4 src = texture(uTexture, vTextureCoord);
  vec2 screenPx = vTextureCoord * uInputSize.xy;

  vec3 grain = texture(uGrain, fract(screenPx / uGrainSize)).rgb;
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
  col *= uTintColor * uBrightness;

  vec2 center = uViewport * 0.5;
  float dist = length(screenPx - center);
  float r0 = min(uViewport.x, uViewport.y) * 0.25;
  float r1 = max(uViewport.x, uViewport.y) * 0.78;
  float vig = clamp((dist - r0) / max(r1 - r0, 1.0), 0.0, 1.0) * uVignetteStrength;
  col = mix(col, uVignetteColor, vig);

  finalColor = vec4(col, src.a);
}
`;

export type PostProcessQuality = 'high' | 'balanced' | 'low';

export class PostProcessFilter extends Filter {
  constructor(grainTexture: Texture, viewW: number, viewH: number) {
    const glProgram = GlProgram.from({
      vertex: defaultFilterVert,
      fragment,
      name: 'mosslight-postprocess',
    });

    super({
      glProgram,
      resolution: 'inherit',
      antialias: 'off',
      resources: {
        uGrain: grainTexture.source,
        postUniforms: {
          uViewport: { value: [viewW, viewH], type: 'vec2<f32>' },
          uGrainSize: { value: grainTexture.width || 512, type: 'f32' },
          uGrainAlpha: { value: 0.13, type: 'f32' },
          uTintColor: { value: [1, 1, 1], type: 'vec3<f32>' },
          uShadowTint: { value: [0.25, 0.22, 0.18], type: 'vec3<f32>' },
          uBrightness: { value: 1.0, type: 'f32' },
          uSaturation: { value: 1.0, type: 'f32' },
          uVignetteColor: { value: [60 / 255, 52 / 255, 42 / 255], type: 'vec3<f32>' },
          uVignetteStrength: { value: 0.22, type: 'f32' },
        },
      },
    });
  }

  setQuality(quality: PostProcessQuality): void {
    this.resolution = quality === 'high' ? 'inherit' : 1;
    this.resources.postUniforms.uniforms.uGrainAlpha = quality === 'low' ? 0 : 0.13;
  }

  setViewport(w: number, h: number): void {
    this.resources.postUniforms.uniforms.uViewport[0] = w;
    this.resources.postUniforms.uniforms.uViewport[1] = h;
  }

  setTimeLighting(lighting: TimeLighting, chillFactor = 0): void {
    const chill = clamp(chillFactor, 0, 1);
    const warmBlend = 0.06 * chill;
    const u = this.resources.postUniforms.uniforms;
    u.uTintColor[0] = lerp(lighting.tintColor[0], 1.02, warmBlend);
    u.uTintColor[1] = lerp(lighting.tintColor[1], 0.99, warmBlend);
    u.uTintColor[2] = lerp(lighting.tintColor[2], 0.94, warmBlend);
    u.uShadowTint[0] = lighting.shadowTint[0];
    u.uShadowTint[1] = lighting.shadowTint[1];
    u.uShadowTint[2] = lighting.shadowTint[2];
    u.uBrightness = lighting.brightness;
    u.uSaturation = lighting.saturation;
    u.uVignetteColor[0] = lighting.vignetteColor[0];
    u.uVignetteColor[1] = lighting.vignetteColor[1];
    u.uVignetteColor[2] = lighting.vignetteColor[2];
    u.uVignetteStrength = Math.min(0.48, lighting.vignetteStrength + 0.085 * chill);
  }
}
