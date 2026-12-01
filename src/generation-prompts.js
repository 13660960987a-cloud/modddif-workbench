// Built-in instructions for image edits. The user supplies one or multiple reference images.
// Orthographic six-view captures: tell the model which side it is looking at so it adapts the reference instead of copying its front.
const VIEW_NOTES={
  front:'Image 1 is the FRONT view of the target, orthographic.',
  back:'Image 1 is the BACK view of the target (the side opposite the front), orthographic. Design the back side consistently with the reference; do not paste the reference front onto it.',
  left:'Image 1 is a SIDE view of the target from its left, orthographic. Design that side consistently with the reference.',
  right:'Image 1 is a SIDE view of the target from its right, orthographic. Design that side consistently with the reference.',
  top:'Image 1 is the TOP view of the target looking straight down, orthographic. Design the top surfaces consistently with the reference.',
  bottom:'Image 1 is the BOTTOM view of the target looking straight up, orthographic. Design the underside consistently with the reference.',
};
const REF_ROLE_LABELS={
  auto:'general appearance reference',
  front:'FRONT view reference',
  back:'BACK view reference',
  left:'LEFT side view reference',
  right:'RIGHT side view reference',
  detail:'CLOSE-UP / DETAIL reference',
  material:'MATERIAL / PATTERN reference',
};

/**
 * 构建多参考图序号、视角角色与优先参照说明，帮助图生图模型综合正背侧面及细节参考。
 */
export function buildReferenceGuide(references=[],view='',primaryIndex=0){
  if(!Array.isArray(references)||!references.length)return '';
  if(references.length===1){
    const role=references[0]?.role||'auto';
    if(role==='auto'||!REF_ROLE_LABELS[role])return '';
    return `Image 2 is specifically a ${REF_ROLE_LABELS[role]}.`;
  }
  const lines=references.map((r,i)=>`- Image ${i+2}: ${REF_ROLE_LABELS[r?.role]||REF_ROLE_LABELS.auto}`);
  const matchIdx=view?references.findIndex(r=>r?.role===view):-1;
  const pIdx=(primaryIndex>=0&&primaryIndex<references.length)?primaryIndex:0;
  let focus='';
  if(matchIdx>=0){
    focus=`\nPrioritize Image ${matchIdx+2} (${REF_ROLE_LABELS[view]}) for this ${view.toUpperCase()} view while staying consistent with all other reference images.`;
  }else{
    const pRole=references[pIdx]?.role||'auto';
    const pLabel=REF_ROLE_LABELS[pRole]||REF_ROLE_LABELS.auto;
    const viewPhrase=view?`this ${view.toUpperCase()} view`:'the texture refinement';
    focus=`\nPrioritize Image ${pIdx+2} (${pLabel}) as the PRIMARY reference for ${viewPhrase} while staying consistent with all other reference images.`;
  }
  return `Reference images (Images 2 to ${references.length+1}) show the SAME subject from multiple angles/details:\n${lines.join('\n')}${focus}`;
}

const CUT_NOTE='The mesh in Image 1 is shown in SECTION: half of the model has been removed so hidden inner surfaces (for example the inner thigh) are visible. Paint only the real outer surfaces that remain, continuing the reference design there. Where the cut exposes a hollow interior or open edge, keep it a flat neutral grey matching Image 1; do not invent new body parts or redraw the missing half.';
const CLOSEUP_NOTE='Image 1 is a CLOSE-UP of only part of the target. Fill the whole frame with fine, sharp surface detail continuing the reference design at this zoom level: small ornaments, engraving, wear, material texture. Keep every edge and shape exactly where Image 1 has it; do not zoom out, recompose, or add the rest of the object.';
// Emission: only parts that light up in the reference (eyes, gems, runes, lava, screens) are coloured; everything else pure black.
function buildEmissivePrompt(references=[]){
  const multi=Array.isArray(references)&&references.length>1;
  const refSubject=multi?`Images 2–${references.length+1}`:'Image 2';
  const refBe=multi?'are appearance references':'is the appearance reference';
  const refIn=multi?`any of ${refSubject}`:'Image 2';
  return `You are a 3D texture artist making an EMISSION (glow) map. Image 1 is the exact target mesh render from the camera view to texture. ${refSubject} ${refBe}. STRICT ALIGNMENT: keep Image 1's exact silhouette, pose, perspective, framing and pixel positions. Output an image that is PURE BLACK (#000000) everywhere EXCEPT the surfaces that actually emit light in ${refIn}: glowing eyes, gems, runes, energy lines, lava, fire, screens, lamps or neon. Paint those glowing parts in their light colour at full brightness with crisp edges and no bloom, halo, lens flare or light spill onto nearby surfaces. Do not draw the object's normal colours, shading, outlines, reflections or highlights. If nothing in the reference glows, output a completely black image. Output only the final square image.`;
}
export function buildGenerationPrompt({channel='color',extra='',view='',cut=false,closeup=false,references=[],primaryIndex=0}={}) {
  const multi=Array.isArray(references)&&references.length>1;
  const refSubject=multi?`Images 2–${references.length+1}`:'Image 2';
  const refPossessive=multi?`${refSubject}'s`:`${refSubject}'s`;
  const color=`You are a professional 3D texture projection artist. Image 1 is the authoritative render of the target 3D mesh from the EXACT camera view to texture. ${refSubject} ${multi?'are appearance references demonstrating the SAME subject from multiple angles/details':'is an appearance reference'}. Generate one high-resolution image to project back onto that same target mesh. STRICT ALIGNMENT: Preserve Image 1's exact silhouette, pose, anatomy, geometry, perspective, framing, subject size, pixel positions, and occlusion. Do not change the camera, crop, zoom, add limbs, or move parts. Transfer only ${refPossessive} colors, material design, textile patterns, markings, and visual style to the visible target surfaces. Adapt the reference to this view; do not copy the reference pose or composition. Produce clean base-color/albedo only: matte, unlit, evenly lit from every side. Metals must show their flat base tint, never mirror reflections, specular highlights, environment reflections, rim light, baked shadows or ambient occlusion. No text, watermark, borders, or UI. Keep all pixels outside the target silhouette the same as Image 1. Output only the final square aligned texture-projection image. The output is NOT a UV atlas, NOT a turntable, and NOT multiple views.`;
  const normal=`You are a 3D normal-map artist. Image 1 is the exact target mesh camera view. ${refSubject}, when present, ${multi?'are material/detail references':'is a material/detail reference'}. Generate a high-resolution CAMERA/VIEW-SPACE normal image aligned pixel-for-pixel with Image 1: identical silhouette, pose, camera, perspective, framing, and occlusion. Encode unit normals as RGB: red is camera-right, green is camera-up, blue is towards the camera, mapped from [-1,1] to [0,1]. A surface facing directly at the camera is RGB(128,128,255). Preserve the target mesh's large-scale shape and add plausible fine surface relief from the reference/current visible texture. Do not output colors, lighting, shadows, specular highlights, text, UV layout, multiple views, or change geometry silhouette. Use RGB(128,128,255) outside the model. Output only the square aligned view-space normal image.`;
  const refGuide=buildReferenceGuide(references,view,primaryIndex);
  return (channel==='normal'?normal:channel==='emissive'?buildEmissivePrompt(references):color)+(VIEW_NOTES[view]?`\n${VIEW_NOTES[view]}`:'')+(refGuide?`\n${refGuide}`:'')+(cut?`\n${CUT_NOTE}`:'')+(closeup?`\n${CLOSEUP_NOTE}`:'')+(extra.trim()?`\nAdditional user preference (keep strict alignment): ${extra.trim()}`:'');
}

// UV refinement: the image is the unwrapped colour atlas, not a camera view. The workbench keeps
// only the fine detail of the answer, so the prompt stresses "same layout, more detail".
export function buildUvRefinePrompt({extra='',references=[],primaryIndex=0}={}) {
  const multi=Array.isArray(references)&&references.length>1;
  const refSubject=multi?`Images 2–${references.length+1}`:'Image 2';
  const base=`Image 1 is a UV texture atlas (unwrapped base-colour map) of a 3D model. ${refSubject} ${multi?'are appearance and material references':'is the appearance reference'}. Improve Image 1: sharpen it and add fine material detail (patina, engraving, scales, scratches, rust specks, fabric weave) that matches the materials in ${refSubject}. STRICT: this is a UV atlas, not a picture. Keep every island, seam, shape and colour region at EXACTLY the same pixel position and size as Image 1. Do not move, merge, rotate or redraw islands; do not add a background, new objects, characters or perspective. Keep large flat areas flat. Keep the empty space between islands unchanged. Output only the refined atlas with the same framing as Image 1.`;
  const refGuide=buildReferenceGuide(references,'',primaryIndex);
  return base+(refGuide?`\n${refGuide}`:'')+(extra.trim()?`\nAdditional requirement: ${extra.trim()}`:'');
}
