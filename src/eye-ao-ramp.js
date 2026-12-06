/**
 * @fileoverview MetaHuman 眼部 4-Stop 程序化 UV Ramp AO 包裹层与眼部透明分层材质工具。
 * 遵循 UE 5.9 `M_eye_occlusion_unified` 架构：通过 4-Stop 垂直 ColorRamp 与水平包角穹顶 Ramp
 * 驱动暖冷双色温正片叠底（Linear→sRGB 精确校准 `THREE.MultiplyBlending`），在无限分辨率下
 * 于眼球前方投射丝绒顺滑的上眼睑投影、眼角包裹影与微暖下睑接触柔影。
 */

/** 默认 4-Stop 眼部 UV Ramp 参数（适配 MetaHuman 官方 eyeshell [0,1]×[0,1] 实际可见眼裂区间） */
export const EYE_AO_RAMP_DEFAULTS = Object.freeze({
  topStop0V: 0.0,
  topStop0Val: 0.90,
  topStop1V: 0.28,
  topStop1Val: 0.68,
  topStop2V: 0.60,
  topStop2Val: 0.00,
  topArchCurve: 0.07,
  outerCornerWidth: 0.30,
  outerCornerStrength: 0.56,
  innerCornerWidth: 0.32,
  innerCornerStrength: 0.62,
  bottomStart: 0.78,
  bottomStrength: 0.16,
  topTintLinear: [0.055, 0.044, 0.046],
  warmTintLinear: [0.30, 0.15, 0.14],
});

/**
 * 判断 Three.js 网格或其原材质属于哪一类 MetaHuman 眼部分层组件。
 * @param {string} [meshName=''] - 网格节点名称。
 * @param {string} [matName=''] - 材质名称。
 * @returns {'ao_shell'|'tearline'|'eyelashes'|null} 眼部透明分层类型。
 */
export function classifyMetaHumanEyePart(meshName = '', matName = '') {
  const hay = `${meshName || ''} ${matName || ''}`.toLowerCase();
  if (/ao_shell|eyeshell|eyeocclusion|eye_occlusion/.test(hay)) return 'ao_shell';
  if (/tearline|lacrimal|eyeedge|eye_edge/.test(hay)) return 'tearline';
  if (/eyelashes/.test(hay)) return 'eyelashes';
  return null;
}

const clamp01 = x => Math.max(0, Math.min(1, x));
const smoothstep = (e0, e1, x) => {
  const span = e1 - e0;
  const t = Math.abs(span) < 1e-6 ? (x >= e1 ? 1 : 0) : clamp01((x - e0) / span);
  return t * t * (3.0 - 2.0 * t);
};

/**
 * 解析计算 4-Stop 垂直眼睑 ColorRamp + 水平眼角穹顶 Ramp 与暖冷双色温正片叠底因子。
 * 与 GPU GLSL Fragment Shader 及 Python 软件光栅器保持 100% 数值一致性。
 * @param {number} u - 归一化横向 UV 坐标（0=外眼角, 1=内眼角）。
 * @param {number} v - 归一化纵向 UV 坐标（0=上眼睑缘, 1=下眼睑缘）。
 * @param {Partial<typeof EYE_AO_RAMP_DEFAULTS>} [params={}] - Ramp 参数（缺失项自动回退默认）。
 * @returns {{ ao: number, topAo: number, cornerAo: number, bottomAo: number, linearMult: [number, number, number], srgbMult: [number, number, number] }} 计算结果。
 */
export function evaluateEyeAoRampCpu(u, v, params = EYE_AO_RAMP_DEFAULTS) {
  const p = params === EYE_AO_RAMP_DEFAULTS ? params : { ...EYE_AO_RAMP_DEFAULTS, ...params };
  const uc = clamp01(u);
  const vc = clamp01(v);

  // 1. 垂直 4-Stop ColorRamp（先按眼裂拱弧随 |2u-1| 向上平滑收拢）
  const dxMid = 2.0 * uc - 1.0;
  const vEff = clamp01(vc + p.topArchCurve * dxMid * dxMid);
  let topAo = 0.0;
  if (vEff <= p.topStop1V) {
    const t0 = smoothstep(p.topStop0V, p.topStop1V, vEff);
    topAo = p.topStop0Val * (1.0 - t0) + p.topStop1Val * t0;
  } else if (vEff <= p.topStop2V) {
    const t1 = smoothstep(p.topStop1V, p.topStop2V, vEff);
    topAo = p.topStop1Val * (1.0 - t1) + p.topStop2Val * t1;
  }

  // 2. 水平内外眼角穹顶包角 Ramp
  const outerT = smoothstep(p.outerCornerWidth, 0.0, uc);
  const innerT = smoothstep(1.0 - p.innerCornerWidth, 1.0, uc);
  const cornerAo = Math.max(outerT * p.outerCornerStrength, innerT * p.innerCornerStrength);

  // 3. 下眼睑次表面微暖接触 Ramp
  const botT = smoothstep(p.bottomStart, 1.0, vc);
  const bottomAo = botT * p.bottomStrength;

  // 4. 暖冷双色温线性正片叠底与 sRGB 精确校准
  const topTint = p.topTintLinear;
  const warmTint = p.warmTintLinear;
  const warmAo = 1.0 - (1.0 - cornerAo) * (1.0 - bottomAo);

  const linearMult = [
    (1.0 + (topTint[0] - 1.0) * topAo) * (1.0 + (warmTint[0] - 1.0) * warmAo),
    (1.0 + (topTint[1] - 1.0) * topAo) * (1.0 + (warmTint[1] - 1.0) * warmAo),
    (1.0 + (topTint[2] - 1.0) * topAo) * (1.0 + (warmTint[2] - 1.0) * warmAo),
  ];
  const invGamma = 1.0 / 2.2;
  const srgbMult = [
    Math.pow(clamp01(linearMult[0]), invGamma),
    Math.pow(clamp01(linearMult[1]), invGamma),
    Math.pow(clamp01(linearMult[2]), invGamma),
  ];

  const ao = clamp01(1.0 - (1.0 - topAo) * (1.0 - warmAo));
  return { ao, topAo, cornerAo, bottomAo, linearMult, srgbMult };
}

/** Uniforms 字段与参数键名映射表（集中维护避免重复分支） */
const UNIFORM_SCALAR_KEYS = [
  ['topStop0V', 'uTopStop0V'],
  ['topStop0Val', 'uTopStop0Val'],
  ['topStop1V', 'uTopStop1V'],
  ['topStop1Val', 'uTopStop1Val'],
  ['topStop2V', 'uTopStop2V'],
  ['topStop2Val', 'uTopStop2Val'],
  ['topArchCurve', 'uTopArchCurve'],
  ['outerCornerWidth', 'uOuterWidth'],
  ['outerCornerStrength', 'uOuterStrength'],
  ['innerCornerWidth', 'uInnerWidth'],
  ['innerCornerStrength', 'uInnerStrength'],
  ['bottomStart', 'uBottomStart'],
  ['bottomStrength', 'uBottomStrength'],
];

/**
 * 实时更新程序化 UV Ramp ShaderMaterial 的 uniform 参数。
 * @param {import('three').ShaderMaterial} mat - 眼部 UV Ramp 材质。
 * @param {Partial<typeof EYE_AO_RAMP_DEFAULTS>} [patch={}] - 要更新的部分参数。
 */
export function updateEyeAoRampUniforms(mat, patch = {}) {
  if (!mat?.uniforms) return;
  for (const [paramKey, uniformKey] of UNIFORM_SCALAR_KEYS) {
    if (patch[paramKey] != null && Number.isFinite(Number(patch[paramKey])) && mat.uniforms[uniformKey]) {
      mat.uniforms[uniformKey].value = Number(patch[paramKey]);
    }
  }
  if (Array.isArray(patch.topTintLinear) && patch.topTintLinear.length >= 3 && mat.uniforms.uTopTintLinear?.value?.set) {
    mat.uniforms.uTopTintLinear.value.set(patch.topTintLinear[0], patch.topTintLinear[1], patch.topTintLinear[2]);
  }
  if (Array.isArray(patch.warmTintLinear) && patch.warmTintLinear.length >= 3 && mat.uniforms.uWarmTintLinear?.value?.set) {
    mat.uniforms.uWarmTintLinear.value.set(patch.warmTintLinear[0], patch.warmTintLinear[1], patch.warmTintLinear[2]);
  }
}

/**
 * 为 Three.js 视口创建真正的 4-Stop 程序化 GLSL UV Ramp 正片叠底 AO 材质。
 * @param {typeof import('three')} THREE - Three.js 命名空间对象。
 * @param {Partial<typeof EYE_AO_RAMP_DEFAULTS>} [opts={}] - 可选覆盖 Ramp 参数。
 * @returns {import('three').ShaderMaterial} 配置好正片叠底与深度安全的着色器材质。
 */
export function createEyeAoRampMaterial(THREE, opts = {}) {
  const p = { ...EYE_AO_RAMP_DEFAULTS, ...opts };
  const topTint = Array.isArray(p.topTintLinear) ? p.topTintLinear : EYE_AO_RAMP_DEFAULTS.topTintLinear;
  const warmTint = Array.isArray(p.warmTintLinear) ? p.warmTintLinear : EYE_AO_RAMP_DEFAULTS.warmTintLinear;

  const uniforms = {
    uTopTintLinear: { value: new THREE.Vector3(topTint[0], topTint[1], topTint[2]) },
    uWarmTintLinear: { value: new THREE.Vector3(warmTint[0], warmTint[1], warmTint[2]) },
  };
  for (const [paramKey, uniformKey] of UNIFORM_SCALAR_KEYS) {
    uniforms[uniformKey] = { value: p[paramKey] };
  }

  const mat = new THREE.ShaderMaterial({
    name: 'MetaHuman_Eye_AO_Ramp_Shader',
    transparent: true,
    // Three.js r180 WebGLState 对 MultiplyBlending 强制要求 premultipliedAlpha: true，
    // 否则会报错并回退混合状态，导致 srgbMult (中心 1.0) 被画成纯白不透明块遮住眼球
    premultipliedAlpha: true,
    depthTest: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
    blending: THREE.MultiplyBlending,
    side: THREE.DoubleSide,
    clipping: true,
    uniforms,
    vertexShader: `
      #include <clipping_planes_pars_vertex>
      varying vec2 vUv;
      void main() {
        vUv = uv;
        vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
        #include <clipping_planes_vertex>
        gl_Position = projectionMatrix * mvPosition;
      }
    `,
    fragmentShader: `
      #include <clipping_planes_pars_fragment>
      uniform float uTopStop0V;
      uniform float uTopStop0Val;
      uniform float uTopStop1V;
      uniform float uTopStop1Val;
      uniform float uTopStop2V;
      uniform float uTopStop2Val;
      uniform float uTopArchCurve;
      uniform float uOuterWidth;
      uniform float uOuterStrength;
      uniform float uInnerWidth;
      uniform float uInnerStrength;
      uniform float uBottomStart;
      uniform float uBottomStrength;
      uniform vec3 uTopTintLinear;
      uniform vec3 uWarmTintLinear;
      varying vec2 vUv;

      void main() {
        #include <clipping_planes_fragment>
        float uc = clamp(vUv.x, 0.0, 1.0);
        float vc = clamp(vUv.y, 0.0, 1.0);

        float dxMid = 2.0 * uc - 1.0;
        float vEff = clamp(vc + uTopArchCurve * dxMid * dxMid, 0.0, 1.0);
        float aTop = 0.0;
        if (vEff <= uTopStop1V) {
          float t0 = smoothstep(uTopStop0V, max(uTopStop1V, uTopStop0V + 1e-4), vEff);
          aTop = mix(uTopStop0Val, uTopStop1Val, t0);
        } else if (vEff <= uTopStop2V) {
          float t1 = smoothstep(uTopStop1V, max(uTopStop2V, uTopStop1V + 1e-4), vEff);
          aTop = mix(uTopStop1Val, uTopStop2Val, t1);
        }

        float outerT = 1.0 - smoothstep(0.0, max(uOuterWidth, 1e-4), uc);
        float innerT = smoothstep(1.0 - max(uInnerWidth, 1e-4), 1.0, uc);
        float aCorner = max(outerT * uOuterStrength, innerT * uInnerStrength);

        float botT = smoothstep(uBottomStart, 1.0, vc);
        float aBot = botT * uBottomStrength;

        float warmAo = 1.0 - (1.0 - aCorner) * (1.0 - aBot);
        vec3 topMult = mix(vec3(1.0), uTopTintLinear, aTop);
        vec3 warmMult = mix(vec3(1.0), uWarmTintLinear, warmAo);
        vec3 linearMult = topMult * warmMult;
        vec3 srgbMult = pow(clamp(linearMult, 0.0, 1.0), vec3(1.0 / 2.2));
        gl_FragColor = vec4(srgbMult, 1.0);
      }
    `,
  });
  mat.userData.isEyeAoRamp = true;
  return mat;
}

/** 默认 ③ 泪腺高光水膜（LacrimalFluid）纯镜面 GLSL 参数：精聚焦于下睑内凹沟，断续晶莹水珠光感 */
export const EYE_TEARLINE_DEFAULTS = Object.freeze({
  vCenter: 0.26,
  vFadeInStart: 0.02,
  vFadeInEnd: 0.16,
  vFadeOutStart: 0.34,
  vFadeOutEnd: 0.54,
  uOuterFadeStart: 0.05,
  uOuterFadeEnd: 0.20,
  uInnerFadeStart: 0.93,
  uInnerFadeEnd: 1.00,
  lakeCenterU: 0.88,
  lakeWidth: 0.10,
  lakeBoost: 0.65,
  glintPower: 280.0,
  glintStrength: 0.95,
  sheenPower: 64.0,
  sheenStrength: 0.08,
  topLightStrength: 0.14,
  rippleStrength: 0.13,
  maxHighlight: 0.85,
});

/**
 * 解析计算泪腺水膜的纵横羽化遮罩、内眼角泪湖增益与多频有机微涟漪衰减因子。
 * 与 GLSL Fragment Shader 保持 100% 数值一致性。
 * @param {number} u - 横向归一化 UV（0=外眼角, 1=内眼角）。
 * @param {number} v - 纵向同心环归一化 UV（0=眼球内缘, 0.26=凹液面脊, 0.54+外皮彻底归零）。
 * @param {Partial<typeof EYE_TEARLINE_DEFAULTS>} [params={}] - 泪腺高光参数。
 * @returns {{ edgeMask: number, lakeFactor: number, microBreakup: number }} 遮罩与调制度结果。
 */
export function evaluateEyeTearlineMaskCpu(u, v, params = EYE_TEARLINE_DEFAULTS) {
  const p = params === EYE_TEARLINE_DEFAULTS ? params : { ...EYE_TEARLINE_DEFAULTS, ...params };
  const uc = clamp01(u);
  const vc = clamp01(v);

  const vIn = smoothstep(p.vFadeInStart, p.vFadeInEnd, vc);
  const vOut = 1.0 - smoothstep(p.vFadeOutStart, p.vFadeOutEnd, vc);
  const uIn = smoothstep(p.uOuterFadeStart, p.uOuterFadeEnd, uc);
  const uOut = 1.0 - smoothstep(p.uInnerFadeStart, p.uInnerFadeEnd, uc);
  const edgeMask = clamp01(vIn * vOut * uIn * uOut);

  const dLake = (uc - p.lakeCenterU) / Math.max(p.lakeWidth, 1e-4);
  const lakeFactor = 1.0 + p.lakeBoost * Math.exp(-0.5 * dLake * dLake);
  const wave = 0.5 + 0.5 * Math.sin(uc * 31.0 + 1.1 * Math.cos(uc * 17.0));
  const microBreakup = 0.38 + 0.62 * Math.pow(wave, 1.6);
  return { edgeMask, lakeFactor, microBreakup };
}

/**
 * 将场景主光、补光的方向、颜色与曝光开关实时同步到泪腺水膜着色器 Uniform。
 * @param {import('three').ShaderMaterial} mat - 泪腺高光 ShaderMaterial。
 * @param {{ keyPosition?: { x: number, y: number, z: number }, keyDir?: { x: number, y: number, z: number }, keyColor?: { r: number, g: number, b: number } | number, fillPosition?: { x: number, y: number, z: number }, fillDir?: { x: number, y: number, z: number }, fillColor?: { r: number, g: number, b: number } | number, intensity?: number, unlit?: boolean }} [lightInfo={}] - 当前灯光状态。
 */
export function updateEyeTearlineLights(mat, lightInfo = {}) {
  if (!mat?.uniforms) return;
  const setNormalizedVec = (uniform, vec) => {
    if (!uniform?.value || !vec) return;
    const x = Number(vec.x) || 0;
    const y = Number(vec.y) || 0;
    const z = Number(vec.z) || 0;
    const len = Math.hypot(x, y, z) || 1;
    uniform.value.set(x / len, y / len, z / len);
  };
  setNormalizedVec(mat.uniforms.uKeyDir, lightInfo.keyDir || lightInfo.keyPosition);
  setNormalizedVec(mat.uniforms.uFillDir, lightInfo.fillDir || lightInfo.fillPosition);

  if (lightInfo.keyColor != null && mat.uniforms.uKeyColor?.value) {
    if (typeof lightInfo.keyColor === 'number' || typeof lightInfo.keyColor === 'string') {
      mat.uniforms.uKeyColor.value.set(lightInfo.keyColor);
    } else if (mat.uniforms.uKeyColor.value.copy) {
      mat.uniforms.uKeyColor.value.copy(lightInfo.keyColor);
    }
  }
  if (lightInfo.fillColor != null && mat.uniforms.uFillColor?.value) {
    if (typeof lightInfo.fillColor === 'number' || typeof lightInfo.fillColor === 'string') {
      mat.uniforms.uFillColor.value.set(lightInfo.fillColor);
    } else if (mat.uniforms.uFillColor.value.copy) {
      mat.uniforms.uFillColor.value.copy(lightInfo.fillColor);
    }
  }
  if (mat.uniforms.uIntensity) {
    if (lightInfo.unlit) {
      mat.uniforms.uIntensity.value = 0.0;
    } else if (lightInfo.intensity != null && Number.isFinite(Number(lightInfo.intensity))) {
      mat.uniforms.uIntensity.value = Math.max(0.0, Number(lightInfo.intensity));
    }
  }
}

/**
 * 为 Three.js 视口创建零漫反射、纯镜面水膜加性高光 + 实时光照联动的泪腺高光材质。
 * 参考 UE5 `M_eye_lacrimal_fluid_unified`、Blender 与 Marmoset 泪液凹液面原理，
 * 使用 `CustomBlending`（One / One 加高光 + Zero / One 保护画布 Alpha），彻底避免灰白塑料边框。
 * @param {typeof import('three')} THREE - Three.js 命名空间对象。
 * @param {Partial<typeof EYE_TEARLINE_DEFAULTS>} [opts={}] - 可选参数覆盖。
 * @returns {import('three').ShaderMaterial} 配置完成的水膜高光着色器材质。
 */
export function createEyeTearlineMaterial(THREE, opts = {}) {
  const p = { ...EYE_TEARLINE_DEFAULTS, ...opts };
  const keyDir = new THREE.Vector3(3, 4, 5).normalize();
  const fillDir = new THREE.Vector3(-3, 2, -3).normalize();

  const uniforms = {
    uKeyDir: { value: keyDir },
    uKeyColor: { value: new THREE.Color(0xffeee2) },
    uFillDir: { value: fillDir },
    uFillColor: { value: new THREE.Color(0x9dbdff) },
    uIntensity: { value: 1.0 },
    uVFades: { value: new THREE.Vector4(p.vFadeInStart, p.vFadeInEnd, p.vFadeOutStart, p.vFadeOutEnd) },
    uUFades: { value: new THREE.Vector4(p.uOuterFadeStart, p.uOuterFadeEnd, p.uInnerFadeStart, p.uInnerFadeEnd) },
    uLakeParams: { value: new THREE.Vector3(p.lakeCenterU, p.lakeWidth, p.lakeBoost) },
    uGlintPower: { value: p.glintPower },
    uGlintStrength: { value: p.glintStrength },
    uSheenPower: { value: p.sheenPower },
    uSheenStrength: { value: p.sheenStrength },
    uTopLightStrength: { value: p.topLightStrength },
    uRippleStrength: { value: p.rippleStrength },
    uMaxHighlight: { value: p.maxHighlight },
  };

  const mat = new THREE.ShaderMaterial({
    name: 'MetaHuman_Eye_Tearline_Specular_Shader',
    transparent: true,
    depthTest: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
    blending: THREE.CustomBlending,
    blendEquation: THREE.AddEquation,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneFactor,
    blendEquationAlpha: THREE.AddEquation,
    blendSrcAlpha: THREE.ZeroFactor,
    blendDstAlpha: THREE.OneFactor,
    side: THREE.DoubleSide,
    clipping: true,
    uniforms,
    vertexShader: `
      #include <clipping_planes_pars_vertex>
      varying vec2 vUv;
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;
      void main() {
        vUv = uv;
        vWorldNormal = normalize(mat3(modelMatrix) * normal);
        vec4 worldPos = modelMatrix * vec4(position, 1.0);
        vWorldPos = worldPos.xyz;
        vec4 mvPosition = viewMatrix * worldPos;
        #include <clipping_planes_vertex>
        gl_Position = projectionMatrix * mvPosition;
      }
    `,
    fragmentShader: `
      #include <clipping_planes_pars_fragment>
      uniform vec3 uKeyDir;
      uniform vec3 uKeyColor;
      uniform vec3 uFillDir;
      uniform vec3 uFillColor;
      uniform float uIntensity;
      uniform vec4 uVFades;
      uniform vec4 uUFades;
      uniform vec3 uLakeParams;
      uniform float uGlintPower;
      uniform float uGlintStrength;
      uniform float uSheenPower;
      uniform float uSheenStrength;
      uniform float uTopLightStrength;
      uniform float uRippleStrength;
      uniform float uMaxHighlight;
      varying vec2 vUv;
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;

      void main() {
        #include <clipping_planes_fragment>
        float uc = clamp(vUv.x, 0.0, 1.0);
        float vc = clamp(vUv.y, 0.0, 1.0);

        float vIn = smoothstep(uVFades.x, max(uVFades.y, uVFades.x + 1e-4), vc);
        float vOut = 1.0 - smoothstep(uVFades.z, max(uVFades.w, uVFades.z + 1e-4), vc);
        float uIn = smoothstep(uUFades.x, max(uUFades.y, uUFades.x + 1e-4), uc);
        float uOut = 1.0 - smoothstep(uUFades.z, max(uUFades.w, uUFades.z + 1e-4), uc);
        float edgeMask = vIn * vOut * uIn * uOut;
        if (edgeMask < 1e-4 || uIntensity <= 1e-4) discard;

        float dLake = (uc - uLakeParams.x) / max(uLakeParams.y, 1e-4);
        float lakeFactor = 1.0 + uLakeParams.z * exp(-0.5 * dLake * dLake);
        float waveBreak = 0.5 + 0.5 * sin(uc * 31.0 + 1.1 * cos(uc * 17.0));
        float microBreakup = 0.38 + 0.62 * pow(waveBreak, 1.6);

        vec3 N = normalize(vWorldNormal);
        if (!gl_FrontFacing) N = -N;
        vec3 upRef = abs(N.y) < 0.98 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
        vec3 T = normalize(cross(upRef, N));
        vec3 B = cross(N, T);

        float rippleWave = sin(uc * 34.0 + vc * 5.0 + 0.8 * cos(uc * 17.0));
        float rippleWaveY = cos(uc * 19.0 - vc * 7.0);
        vec3 nWet = normalize(N + uRippleStrength * (T * rippleWave + B * rippleWaveY * 0.7));

        vec3 V = normalize(cameraPosition - vWorldPos);
        float ndotv = max(dot(nWet, V), 0.0);
        float fresnel = 0.02 + 0.98 * pow(1.0 - ndotv, 4.0);

        vec3 Hk = normalize(normalize(uKeyDir) + V);
        vec3 Hf = normalize(normalize(uFillDir) + V);
        vec3 topDir = normalize(vec3(0.06, 0.88, 0.46));
        vec3 Ht = normalize(topDir + V);

        float nhk = max(dot(nWet, Hk), 0.0);
        float nhf = max(dot(nWet, Hf), 0.0);
        float nht = max(dot(nWet, Ht), 0.0);

        vec3 glintKey = uKeyColor * (pow(nhk, uGlintPower) * uGlintStrength);
        vec3 glintFill = uFillColor * (pow(nhf, uGlintPower) * (uGlintStrength * 0.38));
        vec3 glintTop = vec3(1.0, 0.99, 0.97) * (pow(nht, uGlintPower) * uTopLightStrength);

        vec3 sheenKey = uKeyColor * (pow(nhk, uSheenPower) * uSheenStrength);
        vec3 sheenFill = uFillColor * (pow(nhf, uSheenPower) * (uSheenStrength * 0.45));
        vec3 sheenTop = vec3(1.0, 0.99, 0.97) * (pow(nht, uSheenPower) * (uTopLightStrength * 0.52));

        vec3 specLinear = (glintKey + glintFill + glintTop + (sheenKey + sheenFill + sheenTop) * fresnel)
          * edgeMask * lakeFactor * microBreakup * uIntensity;
        specLinear = min(specLinear, vec3(uMaxHighlight));
        vec3 wetSpecSrgb = pow(clamp(specLinear, 0.0, 1.0), vec3(1.0 / 2.2));
        gl_FragColor = vec4(wetSpecSrgb, 1.0);
      }
    `,
  });
  mat.userData.isEyeTearline = true;
  return mat;
}
