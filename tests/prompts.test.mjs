import test from 'node:test';
import assert from 'node:assert/strict';
import {buildGenerationPrompt} from '../src/generation-prompts.js';
test('reference-only workflow has full alignment prompt without user text',()=>{const prompt=buildGenerationPrompt();assert.match(prompt,/Image 1/);assert.match(prompt,/Image 2/);assert.match(prompt,/STRICT ALIGNMENT/);assert.match(prompt,/NOT a UV atlas/);});
test('normal generation uses camera space, optional user requirement is appended',()=>{const prompt=buildGenerationPrompt({channel:'normal',extra:'精细织物'});assert.match(prompt,/CAMERA\/VIEW-SPACE/);assert.match(prompt,/camera-right/);assert.match(prompt,/精细织物/);});
test('six-view prompts name the side and keep the alignment contract',()=>{const back=buildGenerationPrompt({view:'back'});assert.match(back,/BACK view/);assert.match(back,/STRICT ALIGNMENT/);assert.doesNotMatch(buildGenerationPrompt(),/BACK view/);assert.match(buildGenerationPrompt({channel:'normal',view:'top'}),/TOP view/);});
test('section-cut prompt explains the removed half',()=>{const p=buildGenerationPrompt({view:'left',cut:true});assert.match(p,/SECTION/);assert.match(p,/inner thigh/);assert.doesNotMatch(buildGenerationPrompt({view:'left'}),/SECTION/);});
test('emissive prompt asks for black except glowing parts, keeps alignment',()=>{const p=buildGenerationPrompt({channel:'emissive',view:'front'});assert.match(p,/EMISSION/);assert.match(p,/PURE BLACK/);assert.match(p,/STRICT ALIGNMENT/);assert.match(p,/FRONT view/);assert.doesNotMatch(buildGenerationPrompt(),/EMISSION/);});
import {buildUvRefinePrompt} from '../src/generation-prompts.js';
test('UV refine prompt keeps the atlas layout and adds detail only',()=>{const p=buildUvRefinePrompt();assert.match(p,/UV texture atlas/);assert.match(p,/EXACTLY the same pixel position/);assert.match(p,/Keep large flat areas flat/);assert.match(buildUvRefinePrompt({extra:'更多铜锈'}),/更多铜锈/);});
test('multi-reference prompts number each reference and prioritize matching view',()=>{
  const refs=[{role:'front'},{role:'back'},{role:'detail'}];
  const p=buildGenerationPrompt({view:'back',references:refs});
  assert.match(p,/Images 2–4/);
  assert.match(p,/Image 2: FRONT view reference/);
  assert.match(p,/Image 3: BACK view reference/);
  assert.match(p,/Prioritize Image 3 \(BACK view reference\) for this BACK view/);
  const uv=buildUvRefinePrompt({references:refs});
  assert.match(uv,/Images 2–4/);
  assert.match(uv,/Image 4: CLOSE-UP \/ DETAIL reference/);
  assert.match(uv,/Prioritize Image 2 \(FRONT view reference\) as the PRIMARY reference for the texture refinement/);
});
test('multi-reference prompts respect custom primaryIndex when view has no exact role match',()=>{
  const refs=[{role:'front'},{role:'auto'},{role:'detail'}];
  const p=buildGenerationPrompt({references:refs,primaryIndex:1});
  assert.match(p,/Prioritize Image 3 \(general appearance reference\) as the PRIMARY reference/);
  const uv=buildUvRefinePrompt({references:refs,primaryIndex:2});
  assert.match(uv,/Prioritize Image 4 \(CLOSE-UP \/ DETAIL reference\) as the PRIMARY reference/);
});
test('斜 45° 视角 prompt 与邻接参考图融合规则正确生成',()=>{
  const refs=[{role:'front'},{role:'left'},{role:'back'}];
  const fl=buildGenerationPrompt({view:'front_left',references:refs});
  assert.match(fl,/FRONT-LEFT 45°/);
  assert.match(fl,/Bridge Image 2 \(FRONT view reference\) and Image 3 \(LEFT side view reference\)/);
  const fr=buildGenerationPrompt({view:'front_right',references:refs});
  assert.match(fr,/FRONT-RIGHT 45°/);
  assert.match(fr,/Prioritize Image 2 \(FRONT view reference\) as the PRIMARY guide/);
});

import {computeCameraPoseFromDirection,describeCameraPose,selectReferencesForView} from '../src/camera-pose.js';

test('computeCameraPoseFromDirection 正确解算五类相机偏航与俯仰方位',()=>{
  const front=computeCameraPoseFromDirection([0,0,1],{isOrthographic:false});
  assert.deepEqual(front,{yawDeg:0,pitchDeg:0,nearestView:'front',isOffAxis:false,isOrthographic:false});

  const deg=d=>d*Math.PI/180;
  const r38=computeCameraPoseFromDirection([
    Math.sin(deg(38))*Math.cos(deg(18)),
    Math.sin(deg(18)),
    Math.cos(deg(38))*Math.cos(deg(18)),
  ]);
  assert.equal(r38.yawDeg,38);
  assert.equal(r38.pitchDeg,18);
  assert.equal(r38.nearestView,'front_right');
  assert.equal(r38.isOffAxis,true);

  const l62=computeCameraPoseFromDirection([
    -Math.sin(deg(62))*Math.cos(deg(-12)),
    Math.sin(deg(-12)),
    Math.cos(deg(62))*Math.cos(deg(-12)),
  ]);
  assert.equal(l62.yawDeg,-62);
  assert.equal(l62.pitchDeg,-12);
  assert.equal(l62.nearestView,'front_left');
  assert.equal(l62.isOffAxis,true);

  const l85=computeCameraPoseFromDirection([-Math.sin(deg(85)),0,Math.cos(deg(85))]);
  assert.equal(l85.nearestView,'left');

  const back=computeCameraPoseFromDirection([0,0,-1],{isOrthographic:true});
  assert.equal(back.nearestView,'back');
  assert.equal(back.isOffAxis,true);
  assert.equal(back.isOrthographic,true);

  const top=computeCameraPoseFromDirection([0,1,0]);
  assert.equal(top.nearestView,'top');
  assert.equal(top.pitchDeg,90);
  assert.equal(top.isOffAxis,true);

  assert.match(describeCameraPose(r38),/38° off-axis.*LEFT of the frame.*viewed 18° from above/);
});

test('selectReferencesForView 在侧面与单选模式下正确优先侧视图并尊重 refOnlyActive',()=>{
  const refs=[
    {id:'f',role:'front',dataUrl:'f'},
    {id:'l',role:'left',dataUrl:'l'},
    {id:'d',role:'detail',dataUrl:'d'},
  ];
  // 目标右视图而仅有左视图时，应优先使用侧视图而不是正面参考
  const rightPick=selectReferencesForView(refs,{activeRefId:'f',refOnlyActive:false,view:'right'});
  assert.equal(rightPick[0].id,'l');
  assert.equal(rightPick.length,3);

  const exactPick=selectReferencesForView(refs,{activeRefId:'f',refOnlyActive:false,view:'left'});
  assert.equal(exactPick[0].id,'l');

  const onlyActive=selectReferencesForView(refs,{activeRefId:'f',refOnlyActive:true,view:'left'});
  assert.equal(onlyActive.length,1);
  assert.equal(onlyActive[0].id,'f');
});

test('斜角与引导着色模式下生成 Prompt 必须注入相机姿态锁、反正面偏置与去烤影警告',()=>{
  const pose={yawDeg:38,pitchDeg:18,nearestView:'front_right',isOffAxis:true,isOrthographic:false};
  const prompt=buildGenerationPrompt({
    channel:'color',
    cameraPose:pose,
    guideShading:true,
    references:[{role:'front'}],
  });
  assert.match(prompt,/CAMERA POSE LOCK/);
  assert.match(prompt,/INTERNAL LANDMARK LOCK/);
  assert.match(prompt,/NEVER shift features vertically\/horizontally/);
  assert.doesNotMatch(prompt,/\b(?:far eye|both eyes)\b/i);
  assert.match(prompt,/38° off-axis/);
  assert.match(prompt,/LEFT of the frame/);
  assert.match(prompt,/viewed 18° from above/);
  assert.match(prompt,/NEVER turn, straighten, zoom, or frontalize/);
  assert.match(prompt,/GEOMETRY SHADING NOTE/);
  assert.match(prompt,/NO baked directional shadows/);
  assert.match(prompt,/Re-project those colors and facial details strictly onto Image 1's rotated 3D geometry/);

  const transpPrompt=buildGenerationPrompt({channel:'color',transparentBackground:true});
  assert.match(transpPrompt,/truly transparent \(alpha = 0\)/);
  assert.doesNotMatch(transpPrompt,/#777777/);

  const clayPrompt = buildGenerationPrompt({
    channel: 'color',
    guideShading: true,
    stripTexture: true,
    references: [{ role: 'front' }],
  });
  assert.match(clayPrompt, /untextured neutral clay geometry guide/);
  assert.match(clayPrompt, /ignore its neutral clay tint/);

  const geoLockedPrompt = buildGenerationPrompt({
    channel: 'color',
    tightOrtho: true,
    hasDepthGuide: true,
    hasNormalGuide: true,
    depthIndex: 2,
    normalIndex: 3,
    refStartIndex: 4,
    references: [{ role: 'front' }, { role: 'detail' }],
  });
  assert.match(geoLockedPrompt, /TIGHT ORTHOGRAPHIC FRAMING/);
  assert.match(geoLockedPrompt, /GEOMETRIC CONTROL LOCK/);
  assert.match(geoLockedPrompt, /Image 2/);
  assert.match(geoLockedPrompt, /Image 3/);
  assert.match(geoLockedPrompt, /Images 4–5/);
  assert.match(geoLockedPrompt, /Prioritize Image 4 \(FRONT view reference\)/);
});
