/**
 * @fileoverview MetaHuman 眼部 4-Stop 程序化 UV Ramp AO 模块单元测试。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  EYE_AO_RAMP_DEFAULTS,
  classifyMetaHumanEyePart,
  evaluateEyeAoRampCpu,
  updateEyeAoRampUniforms,
  createEyeAoRampMaterial,
  EYE_TEARLINE_DEFAULTS,
  evaluateEyeTearlineMaskCpu,
  updateEyeTearlineLights,
  createEyeTearlineMaterial,
} from '../src/eye-ao-ramp.js';

test('classifyMetaHumanEyePart 精准识别 MetaHuman 预览与官方眼部分层组件', () => {
  assert.equal(classifyMetaHumanEyePart('MetaHuman_Eye_AO_Shell', 'MetaHuman_Eye_AO_Shell'), 'ao_shell');
  assert.equal(classifyMetaHumanEyePart('eyeshell_lod0_mesh', 'MI_Face_EyeShell'), 'ao_shell');
  assert.equal(classifyMetaHumanEyePart('EyeOcclusion_L', ''), 'ao_shell');

  assert.equal(classifyMetaHumanEyePart('MetaHuman_Eye_Tearline_Lacrimal', 'MetaHuman_Eye_Tearline_Lacrimal'), 'tearline');
  assert.equal(classifyMetaHumanEyePart('eyeEdge_lod0_mesh', 'MI_Face_LacrimalFluid'), 'tearline');

  assert.equal(classifyMetaHumanEyePart('MetaHuman_Eyelashes_3D', 'MetaHuman_Eyelashes_3D'), 'eyelashes');
  assert.equal(classifyMetaHumanEyePart('eyelashes_lod0_mesh', 'MI_Face_Eyelashes'), 'eyelashes');

  assert.equal(classifyMetaHumanEyePart('MetaHuman_Eye_Left', 'MetaHuman_Eye_Iris_Wet'), null);
  assert.equal(classifyMetaHumanEyePart('MetaHuman_Head_Conform_OpenEyes', 'MetaHuman_Head_Skin'), null);
});

test('evaluateEyeAoRampCpu 验证 4-Stop 曲线、暖冷双色温、中心零遮蔽与 sRGB 精确校准', () => {
  // 中心视窗 (0.5, 0.65) 完全全透：linearMult 与 srgbMult 均为 [1, 1, 1]
  const center = evaluateEyeAoRampCpu(0.5, 0.65);
  assert.equal(center.ao, 0);
  assert.deepEqual(center.linearMult, [1, 1, 1]);
  assert.deepEqual(center.srgbMult, [1, 1, 1]);

  // 上眼睑第 0 Stop (v=0): topAo = 0.90，第 1 Stop (v=0.28): topAo = 0.68，第 2 Stop (v=0.60): topAo = 0
  const s0 = evaluateEyeAoRampCpu(0.5, 0.0);
  const s1 = evaluateEyeAoRampCpu(0.5, 0.28);
  const s2 = evaluateEyeAoRampCpu(0.5, 0.60);
  assert.ok(Math.abs(s0.topAo - 0.90) < 1e-6, `Stop 0 应为 0.90，实际 ${s0.topAo}`);
  assert.ok(Math.abs(s1.topAo - 0.68) < 1e-6, `Stop 1 应为 0.68，实际 ${s1.topAo}`);
  assert.equal(s2.topAo, 0, `Stop 2 应归 0，实际 ${s2.topAo}`);

  // 上眼睑深影应使用偏冷深茶褐 topTintLinear，且 srgbMult === pow(linearMult, 1/2.2)
  for (let c = 0; c < 3; c++) {
    assert.ok(Math.abs(s1.srgbMult[c] - Math.pow(s1.linearMult[c], 1 / 2.2)) < 1e-6);
  }
  assert.ok(s1.linearMult[0] > s1.linearMult[1], '上睑阴影保持微冷褐略偏暖 R>=G>=B 自然色调');

  // 外内眼角对称穹顶包裹（u=0.05 与 u=0.98）呈现 warmTintLinear 暖红棕阴影（R 明亮显著高于 G/B）
  const innerCorner = evaluateEyeAoRampCpu(0.98, 0.58);
  assert.ok(innerCorner.cornerAo >= 0.50 && innerCorner.cornerAo <= 0.64, `内眼角 cornerAo 应约 0.62，实际 ${innerCorner.cornerAo}`);
  assert.ok(innerCorner.linearMult[0] - innerCorner.linearMult[1] > 0.05, '眼角阴影必须体现次表面暖肉色调');

  // 下眼睑保持 <= 0.16 浅接触影
  const lowerEdge = evaluateEyeAoRampCpu(0.5, 1.0);
  assert.ok(Math.abs(lowerEdge.bottomAo - 0.16) < 1e-6, `下睑 bottomAo 应为 0.16，实际 ${lowerEdge.bottomAo}`);
});

test('createEyeAoRampMaterial 与 updateEyeAoRampUniforms 构造及实时调节 4-Stop ShaderMaterial', () => {
  const mat = createEyeAoRampMaterial(THREE);
  assert.equal(mat.isShaderMaterial, true);
  assert.equal(mat.transparent, true);
  assert.equal(mat.premultipliedAlpha, true);
  assert.equal(mat.depthTest, true);
  assert.equal(mat.depthWrite, false);
  assert.equal(mat.polygonOffset, true);
  assert.equal(mat.blending, THREE.MultiplyBlending);
  assert.equal(mat.side, THREE.DoubleSide);
  assert.equal(mat.userData.isEyeAoRamp, true);

  assert.equal(mat.uniforms.uTopStop0Val.value, EYE_AO_RAMP_DEFAULTS.topStop0Val);
  assert.equal(mat.uniforms.uTopStop1Val.value, EYE_AO_RAMP_DEFAULTS.topStop1Val);
  assert.equal(mat.uniforms.uTopStop2V.value, EYE_AO_RAMP_DEFAULTS.topStop2V);
  assert.equal(mat.uniforms.uBottomStrength.value, EYE_AO_RAMP_DEFAULTS.bottomStrength);
  assert.match(mat.fragmentShader, /gl_FragColor\s*=\s*vec4\(srgbMult,\s*1\.0\)/);

  // 验证动态更新 Ramp 参数
  updateEyeAoRampUniforms(mat, { topStop1Val: 0.72, warmTintLinear: [0.40, 0.20, 0.18] });
  assert.equal(mat.uniforms.uTopStop1Val.value, 0.72);
  assert.ok(Math.abs(mat.uniforms.uWarmTintLinear.value.x - 0.40) < 1e-6);

  const cloned = mat.clone();
  assert.equal(cloned.userData.isEyeAoRamp, true);
  assert.equal(cloned.premultipliedAlpha, true);
  assert.equal(cloned.blending, THREE.MultiplyBlending);
  mat.dispose();
  cloned.dispose();
});

test('evaluateEyeTearlineMaskCpu 验证纵横羽化边界归零、槽心峰值与内眼角泪湖增益', () => {
  assert.equal(evaluateEyeTearlineMaskCpu(0.5, 0.0).edgeMask, 0);
  assert.equal(evaluateEyeTearlineMaskCpu(0.5, 0.55).edgeMask, 0);
  assert.equal(evaluateEyeTearlineMaskCpu(0.5, 1.0).edgeMask, 0);
  assert.equal(evaluateEyeTearlineMaskCpu(0.0, 0.26).edgeMask, 0);

  const groove = evaluateEyeTearlineMaskCpu(0.5, EYE_TEARLINE_DEFAULTS.vCenter);
  assert.equal(groove.edgeMask, 1);

  const lake = evaluateEyeTearlineMaskCpu(EYE_TEARLINE_DEFAULTS.lakeCenterU, EYE_TEARLINE_DEFAULTS.vCenter);
  assert.ok(lake.edgeMask > 0.9, `内眼角泪湖 edgeMask 应 > 0.9，实际 ${lake.edgeMask}`);
  assert.ok(lake.lakeFactor > 1.3, `内眼角泪湖增益应 > 1.3，实际 ${lake.lakeFactor}`);
  assert.ok(lake.microBreakup >= 0.37 && lake.microBreakup <= 1.02);
});

test('createEyeTearlineMaterial 与 updateEyeTearlineLights 验证纯镜面 CustomBlending 与实时光照同步', () => {
  const mat = createEyeTearlineMaterial(THREE);
  assert.equal(mat.isShaderMaterial, true);
  assert.equal(mat.transparent, true);
  assert.equal(mat.depthTest, true);
  assert.equal(mat.depthWrite, false);
  assert.equal(mat.polygonOffset, true);
  assert.equal(mat.blending, THREE.CustomBlending);
  assert.equal(mat.blendSrc, THREE.OneFactor);
  assert.equal(mat.blendDst, THREE.OneFactor);
  assert.equal(mat.blendSrcAlpha, THREE.ZeroFactor);
  assert.equal(mat.blendDstAlpha, THREE.OneFactor);
  assert.equal(mat.side, THREE.DoubleSide);
  assert.equal(mat.userData.isEyeTearline, true);

  updateEyeTearlineLights(mat, {
    keyPosition: new THREE.Vector3(-4, 3, 0),
    keyColor: new THREE.Color(0xffba7a),
    intensity: 1.4,
    unlit: false,
  });
  assert.ok(Math.abs(mat.uniforms.uKeyDir.value.length() - 1.0) < 1e-6);
  assert.ok(mat.uniforms.uKeyDir.value.x < -0.7);
  assert.equal(mat.uniforms.uIntensity.value, 1.4);

  updateEyeTearlineLights(mat, { unlit: true });
  assert.equal(mat.uniforms.uIntensity.value, 0);

  const cloned = mat.clone();
  assert.equal(cloned.userData.isEyeTearline, true);
  assert.equal(cloned.blending, THREE.CustomBlending);
  assert.equal(cloned.blendSrc, THREE.OneFactor);
  assert.equal(cloned.blendDst, THREE.OneFactor);
  assert.equal(cloned.blendSrcAlpha, THREE.ZeroFactor);
  assert.equal(cloned.blendDstAlpha, THREE.OneFactor);
  mat.dispose();
  cloned.dispose();
});
