import { describeCameraPose } from './camera-pose.js';

// Built-in instructions for image edits. The user supplies one or multiple reference images.
// Orthographic six-view captures: tell the model which side it is looking at so it adapts the reference instead of copying its front.
const VIEW_NOTES={
  front:'Image 1 is the FRONT view of the target, orthographic.',
  back:'Image 1 is the BACK view of the target (the side opposite the front), orthographic. Design the back side consistently with the reference; do not paste the reference front onto it.',
  left:'Image 1 is a SIDE view of the target from its left, orthographic. Design that side consistently with the reference.',
  right:'Image 1 is a SIDE view of the target from its right, orthographic. Design that side consistently with the reference.',
  top:'Image 1 is the TOP view of the target looking straight down, orthographic. Design the top surfaces consistently with the reference.',
  bottom:'Image 1 is the BOTTOM view of the target looking straight up, orthographic. Design the underside consistently with the reference.',
  front_left:'Image 1 is a THREE-QUARTER diagonal view (FRONT-LEFT 45°) of the target, orthographic. Render crisp, unstretched surface texture across brow ridges, horn roots, cheeks, and oblique slopes visible at 45°.',
  front_right:'Image 1 is a THREE-QUARTER diagonal view (FRONT-RIGHT 45°) of the target, orthographic. Render crisp, unstretched surface texture across brow ridges, horn roots, cheeks, and oblique slopes visible at 45°.',
  back_left:'Image 1 is a THREE-QUARTER rear diagonal view (BACK-LEFT 45°) of the target, orthographic. Keep seam transitions and oblique side details clean and unstretched.',
  back_right:'Image 1 is a THREE-QUARTER rear diagonal view (BACK-RIGHT 45°) of the target, orthographic. Keep seam transitions and oblique side details clean and unstretched.',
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
 * 构建相机姿态锁定与反人脸正面偏置指令（精简高信噪比配方，避免诱发远侧五官回转与构图缩放）。
 */
export function buildCameraPoseLock({cameraPose=null,view='',channel='color',guideShading=false,stripTexture=false,tightOrtho=false,hasDepthGuide=false,hasNormalGuide=false,depthIndex=2,normalIndex=3,refStartIndex=2}={}){
  const effectiveView=view||cameraPose?.nearestView||'';
  const isNonFrontView=Boolean(effectiveView&&effectiveView!=='front');
  const poseDesc=describeCameraPose(cameraPose);
  const primaryRefName=`Image ${Math.max(2,Number(refStartIndex)||2)}`;

  if(channel!=='color'){
    const nonColorParts=[];
    if(poseDesc)nonColorParts.push(`CAMERA POSE LOCK: Image 1 is rendered at ${poseDesc}; preserve its exact rotated 3D perspective and pixel alignment without frontalizing or rotating.`);
    if(tightOrtho)nonColorParts.push('TIGHT ORTHOGRAPHIC FRAMING: Image 1 is a tight-cropped orthographic projection filling the 1:1 square with zero perspective distortion; keep exact bounding box and scale.');
    if(hasDepthGuide||hasNormalGuide)nonColorParts.push('GEOMETRIC DEPTH & NORMAL LOCK: Strictly match the attached depth/normal maps pixel-for-pixel.');
    return nonColorParts.join('\n');
  }

  const parts=[];
  if(poseDesc){
    parts.push(`CAMERA POSE LOCK: Image 1 is rendered at ${poseDesc}, NOT a straight-on view. Preserve Image 1's EXACT head orientation, pixel scale, framing, outer contour, nose silhouette, and self-occlusion — NEVER turn, straighten, zoom, or frontalize the face toward the camera.`);
  }else if(isNonFrontView){
    parts.push(`CAMERA POSE LOCK: Image 1 is rendered from a strict ${effectiveView.toUpperCase()} angle, NOT a frontal portrait. Preserve Image 1's EXACT orientation, pixel scale, contour, and self-occlusion — NEVER turn, straighten, zoom, or frontalize the subject toward the camera.`);
  }else{
    parts.push("HEAD-POSE LOCK: Keep Image 1's exact angle, scale, nose contour, and occlusion unchanged; do not turn or frontalize the head.");
  }

  parts.push(`INTERNAL LANDMARK LOCK: Keep every visible anatomical/surface landmark (brow ridge, eyelid crease, nose tip, nostrils, mouth seam, ear contour) at its EXACT pixel coordinates in Image 1 — NEVER shift features vertically/horizontally or substitute ${primaryRefName}'s facial proportions.`);

  if(tightOrtho){
    parts.push('TIGHT ORTHOGRAPHIC FRAMING: Image 1 is a tight-cropped orthographic projection filling the 1:1 square with zero perspective distortion; preserve the exact bounding box, center, and pixel scale without zooming out or padding margins.');
  }

  if(hasDepthGuide||hasNormalGuide){
    const guides=[hasDepthGuide?`linear depth map (Image ${depthIndex}, white = nearest surface, black = distant/background)`:'',hasNormalGuide?`camera-space normal map (Image ${normalIndex}, RGB surface orientation)`:''].filter(Boolean).join(' and ');
    parts.push(`GEOMETRIC CONTROL LOCK: Strictly obey the attached ${guides}; keep all facial features, eyelids, nostrils, lips, and silhouette locked pixel-for-pixel to the 3D geometry guides.`);
  }

  if(guideShading){
    parts.push(
      stripTexture
        ?`GEOMETRY SHADING NOTE: Image 1 is an untextured neutral clay geometry guide revealing ONLY the 3D surface contours and pose — ignore its neutral clay tint and paint full reference colors/skin tones from ${primaryRefName} with clean, flat, unlit matte base-color albedo and NO baked directional shadows or specular highlights.`
        :'GEOMETRY SHADING NOTE: Image 1 shows subtle neutral clay shading only to reveal the 3D surface contours and exact pose; output clean, flat, unlit matte base-color albedo with NO baked directional shadows or specular highlights.'
    );
  }
  return parts.join('\n');
}

/**
 * 构建多参考图序号、视角角色与优先参照说明，并在非正视角下注入防照抄正面构图约束。
 */
export function buildReferenceGuide(references=[],view='',primaryIndex=0,{cameraPose=null,refStartIndex=2}={}){
  if(!Array.isArray(references)||!references.length)return '';
  const baseIdx=Math.max(2,Number(refStartIndex)||2);
  const effectiveView=view||cameraPose?.nearestView||'';
  const isNonFrontal=Boolean(cameraPose?.isOffAxis||(effectiveView&&effectiveView!=='front'));
  const crossViewNote=isNonFrontal
    ?' Re-project those colors and facial details strictly onto Image 1\'s rotated 3D geometry without copying a front-facing reference angle or centered symmetry.'
    :'';

  if(references.length===1){
    const role=references[0]?.role||'auto';
    const hasExplicitRole=role!=='auto'&&Boolean(REF_ROLE_LABELS[role]);
    if(!hasExplicitRole&&!isNonFrontal)return '';
    const head=hasExplicitRole
      ?`Image ${baseIdx} is specifically a ${REF_ROLE_LABELS[role]}.`
      :`Image ${baseIdx} is an appearance reference ONLY for skin tone, facial features, markings, and surface materials.`;
    return crossViewNote?`${head}${crossViewNote}`:head;
  }

  const lines=references.map((r,i)=>`- Image ${i+baseIdx}: ${REF_ROLE_LABELS[r?.role]||REF_ROLE_LABELS.auto}`);
  const matchIdx=effectiveView?references.findIndex(r=>r?.role===effectiveView):-1;
  const diagParts=effectiveView&&/^(front|back)_(left|right)$/i.test(effectiveView)?effectiveView.toLowerCase().split('_'):null;
  const pIdx=(primaryIndex>=0&&primaryIndex<references.length)?primaryIndex:0;
  let focus='';
  if(matchIdx>=0){
    focus=`\nPrioritize Image ${matchIdx+baseIdx} (${REF_ROLE_LABELS[effectiveView]}) for this ${effectiveView.toUpperCase()} view while staying consistent with all other reference images.`;
  }else if(diagParts){
    const idxA=references.findIndex(r=>r?.role===diagParts[0]);
    const idxB=references.findIndex(r=>r?.role===diagParts[1]);
    if(idxA>=0&&idxB>=0){
      focus=`\nBridge Image ${idxA+baseIdx} (${REF_ROLE_LABELS[diagParts[0]]}) and Image ${idxB+baseIdx} (${REF_ROLE_LABELS[diagParts[1]]}) seamlessly for this ${effectiveView.toUpperCase()} 3/4 view while staying consistent with all other reference images.`;
    }else if(idxA>=0||idxB>=0){
      const k=idxA>=0?idxA:idxB;
      const rRole=references[k]?.role||'auto';
      focus=`\nPrioritize Image ${k+baseIdx} (${REF_ROLE_LABELS[rRole]||REF_ROLE_LABELS.auto}) as the PRIMARY guide for this ${effectiveView.toUpperCase()} 3/4 view while staying consistent with all other reference images.`;
    }else{
      const pRole=references[pIdx]?.role||'auto';
      const pLabel=REF_ROLE_LABELS[pRole]||REF_ROLE_LABELS.auto;
      focus=`\nPrioritize Image ${pIdx+baseIdx} (${pLabel}) as the PRIMARY reference for this ${effectiveView.toUpperCase()} view while staying consistent with all other reference images.`;
    }
  }else{
    const pRole=references[pIdx]?.role||'auto';
    const pLabel=REF_ROLE_LABELS[pRole]||REF_ROLE_LABELS.auto;
    const viewPhrase=effectiveView?`this ${effectiveView.toUpperCase()} view`:'the texture refinement';
    focus=`\nPrioritize Image ${pIdx+baseIdx} (${pLabel}) as the PRIMARY reference for ${viewPhrase} while staying consistent with all other reference images.`;
  }
  const crossLine=isNonFrontal
    ?'\nCROSS-VIEW LOCK: Use these references strictly for skin tone, facial markings, and material appearance — NEVER copy a front-facing reference\'s straight-on angle, framing, or bilateral symmetry onto Image 1.'
    :'';
  return `Reference images (Images ${baseIdx} to ${references.length+baseIdx-1}) show the SAME subject from multiple angles/details:\n${lines.join('\n')}${focus}${crossLine}`;
}

const CUT_NOTE='The mesh in Image 1 is shown in SECTION: half of the model has been removed so hidden inner surfaces (for example the inner thigh) are visible. Paint only the real outer surfaces that remain, continuing the reference design there. Where the cut exposes a hollow interior or open edge, keep it a flat neutral grey matching Image 1; do not invent new body parts or redraw the missing half.';
const CLOSEUP_NOTE='Image 1 is a CLOSE-UP of only part of the target. Fill the whole frame with fine, sharp surface detail continuing the reference design at this zoom level: small ornaments, engraving, wear, material texture. Keep every edge and shape exactly where Image 1 has it; do not zoom out, recompose, or add the rest of the object.';
// Emission: only parts that light up in the reference (eyes, gems, runes, lava, screens) are coloured; everything else pure black.
function buildEmissivePrompt(references=[],refStartIndex=2){
  const baseIdx=Math.max(2,Number(refStartIndex)||2);
  const multi=Array.isArray(references)&&references.length>1;
  const refSubject=multi?`Images ${baseIdx}–${references.length+baseIdx-1}`:`Image ${baseIdx}`;
  const refBe=multi?'are appearance references':'is the appearance reference';
  const refIn=multi?`any of ${refSubject}`:`Image ${baseIdx}`;
  return `You are a 3D texture artist making an EMISSION (glow) map. Image 1 is the exact target mesh render from the camera view to texture. ${refSubject} ${refBe}. STRICT ALIGNMENT: keep Image 1's exact silhouette, pose, perspective, framing and pixel positions. Output an image that is PURE BLACK (#000000) everywhere EXCEPT the surfaces that actually emit light in ${refIn}: glowing eyes, gems, runes, energy lines, lava, fire, screens, lamps or neon. Paint those glowing parts in their light colour at full brightness with crisp edges and no bloom, halo, lens flare or light spill onto nearby surfaces. Do not draw the object's normal colours, shading, outlines, reflections or highlights. If nothing in the reference glows, output a completely black image. Output only the final square image.`;
}
export function buildGenerationPrompt({channel='color',normalMode='normal',extra='',view='',cut=false,closeup=false,references=[],primaryIndex=0,fromColorMap=false,cameraPose=null,guideShading=false,stripTexture=false,transparentBackground=false,tightOrtho=false,hasDepthGuide=false,hasNormalGuide=false,depthIndex=2,normalIndex=3,refStartIndex=2}={}) {
  const baseIdx=Math.max(2,Number(refStartIndex)||2);
  const hasRefs=Array.isArray(references)&&references.length>0;
  const multi=hasRefs&&references.length>1;
  const refSubject=multi?`Images ${baseIdx}–${references.length+baseIdx-1}`:`Image ${baseIdx}`;
  const bgRule=transparentBackground
    ?'Keep all pixels outside the target silhouette AND inside any open cutouts/holes (such as eye sockets) truly transparent (alpha = 0), matching Image 1. Do NOT render a grey/white backdrop or checkerboard.'
    :'Keep all pixels outside the target silhouette the same flat neutral grey (#777777) as Image 1.';
  const color=`You are a professional 3D texture projection artist. Image 1 is the authoritative render of the target 3D mesh from the EXACT camera view to texture. ${refSubject} ${multi?'are appearance references demonstrating the SAME subject from multiple angles/details':'is an appearance reference'}. Generate one high-resolution image to project back onto that same target mesh. STRICT ALIGNMENT: Preserve Image 1's exact silhouette, pose, anatomy, geometry, perspective, framing, subject size, pixel positions, and occlusion. Do not change the camera, crop, zoom, scale, add limbs, or move parts. Transfer only ${refSubject}'s colors, material design, facial features, textile patterns, markings, and visual style to Image 1's visible target surfaces. Adapt the reference to this view; do not copy the reference pose or composition. Produce clean base-color/albedo only: matte, unlit, evenly lit from every side. Metals must show their flat base tint, never mirror reflections, specular highlights, environment reflections, rim light, baked shadows or ambient occlusion. No text, watermark, borders, or UI. ${bgRule} Output only the final square aligned texture-projection image. The output is NOT a UV atlas, NOT a turntable, and NOT multiple views.`;
  const normal=`You are a 3D normal-map artist. Image 1 is the exact target mesh camera view. ${refSubject}, when present, ${multi?'are material/detail references':'is a material/detail reference'}. Generate a high-resolution CAMERA/VIEW-SPACE normal image aligned pixel-for-pixel with Image 1: identical silhouette, pose, camera, perspective, framing, and occlusion. Encode unit normals as RGB: red is camera-right, green is camera-up, blue is towards the camera, mapped from [-1,1] to [0,1]. A surface facing directly at the camera is RGB(128,128,255). Preserve the target mesh's large-scale shape and add plausible fine surface relief from the reference/current visible texture. Do not output colors, lighting, shadows, specular highlights, text, UV layout, multiple views, or change geometry silhouette. Use RGB(128,128,255) outside the model. Output only the square aligned view-space normal image.`;
  const height=`You are a 3D relief and micro-displacement artist. Image 1 is the exact target mesh camera view. ${refSubject}, when present, ${multi?'are surface relief & material references':'is a surface relief & material reference'}. Generate a high-resolution PURE GRAYSCALE HEIGHT / BUMP RELIEF MAP aligned pixel-for-pixel with Image 1: identical silhouette, pose, camera, perspective, framing, cutouts/holes, and occlusion. COLOR-TO-RELIEF REGISTRATION: Every existing crack, groove, scratch, chipped paint step, seam, rivet, and carving ridge visible on Image 1 MUST align at the exact same pixel coordinates in your height map (grooves darker, raised carving edges brighter), while flat painted color zones remain mid-grey (#808080). HEIGHT ENCODING: Pure white (#FFFFFF) represents raised carvings, ridges, embossing, weld beads, stitches, scales, and protruding micro-surface relief; mid-grey (#808080) represents neutral flat base surfaces; pure black (#000000) represents deep recessed grooves, engraved lines, pores, cracks, and seams. STRICT SEPARATION FROM PAINT COLOR: Do NOT encode flat painted pigment lightness/darkness (such as dark red or black paint vs light paint), cast shadows, ambient occlusion, or specular highlights as height — ONLY physical 3D surface elevation/indentation counts. No color hues, NO purple/blue RGB normal encoding, NO shaded 3D lighting, NO text, NO borders, NO UV atlas, NO multiple views. Output only the final square grayscale relief height map.`;
  const heightFromColor=`COLOR-MAP-TO-HEIGHT CONVERTER: You are a senior 3D PBR height-map & displacement converter. Image 1 is an unlit, already-textured BASE-COLOR render of the target 3D model from the exact camera view.${hasRefs?` Subtle material detail cues are also shown in ${refSubject}.`:''} Convert Image 1's visible surface textures and material semantics into a high-resolution PURE GRAYSCALE HEIGHT / BUMP RELIEF MAP aligned pixel-for-pixel with Image 1 (identical silhouette, pose, perspective, framing, cutouts/holes, and exact pixel coordinates). SEMANTIC RELIEF SYNTHESIS: Interpret real 3D physical relief from the painted surface — paint raised carvings, embossed ornaments, embroidery threads, stitches, rivets, buckles, scales, ridges, and peeling paint edges brighter toward pure white (#FFFFFF); paint recessed cracks, engraved grooves, crevices, wrinkles, pores, and wear scratches darker toward pure black (#000000); keep neutral base areas mid-grey (#808080). STRICT PIGMENT SEPARATION: Flat painted dyes, ink prints, makeup blush, stripes, and pure albedo tint shifts on smooth areas MUST stay flat mid-grey (#808080) — NEVER turn pure paint lightness differences, shadows, or highlights into fake steps. No color hues, NO purple/blue RGB normal encoding, NO shaded 3D lighting, NO text, NO borders, NO UV atlas, NO multiple views. Output only the final square grayscale relief height map.`;
  const poseLock=buildCameraPoseLock({cameraPose,view,channel,guideShading,stripTexture,tightOrtho,hasDepthGuide,hasNormalGuide,depthIndex,normalIndex,refStartIndex:baseIdx});
  const refGuide=buildReferenceGuide(references,view,primaryIndex,{cameraPose,refStartIndex:baseIdx});
  const body=channel==='normal'?(normalMode==='height'?(fromColorMap?heightFromColor:height):normal):channel==='emissive'?buildEmissivePrompt(references,baseIdx):color;
  return body+(VIEW_NOTES[view]?`\n${VIEW_NOTES[view]}`:'')+(poseLock?`\n${poseLock}`:'')+(refGuide?`\n${refGuide}`:'')+(cut?`\n${CUT_NOTE}`:'')+(closeup?`\n${CLOSEUP_NOTE}`:'')+(extra.trim()?`\nAdditional user preference (keep strict alignment): ${extra.trim()}`:'');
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
