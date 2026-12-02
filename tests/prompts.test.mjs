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
