import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import { transferBake } from './transfer-bake.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { bakeAO } from './ao-bake.js';
import { mergeDetail } from './uv-refine.js';
import { bakeVertexCurvature, normalMapCurvature, buildShadeCanvas, applyShade } from './shape-shade.js';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import {
  bakeProjection,
  gpuLimits,
  checkBakeSize,
  alignViewColors,
  accumulateView,
  accumulateMax,
  finishAccumulator,
  GRAZING_GUARD_PRESETS,
  DEFAULT_SINGLE_FADE,
  DEFAULT_MULTI_FADE,
  DEFAULT_DIAGONAL_MULTI_FADE,
} from './texture-engine.js';
import { computeCameraPoseFromDirection } from './camera-pose.js';
import { colorCanvasToAlignedNormalCanvas, flipNormalGreenPixels, sanitizeTangentNormalPixels, NORMAL_DETAIL_PRESETS } from './normal-detail.js';
import { buildUvIslandMap, applyUvIslandMask, drawUvBrushMaskStroke } from './uv-islands.js';
import { computeTightOrthoFrustum } from './geometry-guides.js';
import {
  classifyMetaHumanEyePart,
  createEyeAoRampMaterial,
  updateEyeAoRampUniforms,
  createEyeTearlineMaterial,
  updateEyeTearlineLights,
} from './eye-ao-ramp.js';

const canvasOf = size => Object.assign(document.createElement('canvas'), { width: size, height: size });
const imageOf = url => new Promise((resolve, reject) => { const image = new Image(); image.onload = () => resolve(image); image.onerror = () => reject(new Error('无法读取图片，请使用 PNG、JPEG 或 WebP。')); image.src = url; });
const download = (blob, name) => { const url = URL.createObjectURL(blob); const a = document.createElement('a'); a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 30000); };
const saveCanvas = (canvas, name) => new Promise(resolve => canvas.toBlob(blob => { if (blob) download(blob, name); resolve(!!blob); }, 'image/png'));
const tick = () => new Promise(r => requestAnimationFrame(r));

export function createScene(container, notify = () => {}, onChange = () => {}) {
  const scene = new THREE.Scene();
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.localClippingEnabled = true;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1;
  renderer.domElement.className = 'three-canvas';
  container.appendChild(renderer.domElement);
  const perspective = new THREE.PerspectiveCamera(36, 1, .01, 100);
  const orthographic = new THREE.OrthographicCamera(-1, 1, 1, -1, .01, 100);
  let camera = perspective;
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true; controls.minDistance = .3; controls.maxDistance = 15;
  // Image-based lighting: metals reflect their surroundings; without it metalness=1 renders black.
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envMap = pmrem.fromScene(new RoomEnvironment(), .04).texture;
  scene.environment = envMap; scene.environmentIntensity = .9;
  const hemi = new THREE.HemisphereLight(0xe6ecff, 0x313039, .6);
  const key = new THREE.DirectionalLight(0xffeee2, 2.2); key.position.set(3, 4, 5);
  const fill = new THREE.DirectionalLight(0x9dbdff, .8); fill.position.set(-3, 2, -3);
  const lightState = { angle: 31, height: .6, intensity: 1, unlit: false };
  scene.add(hemi, key, fill);
  const group = new THREE.Group(); scene.add(group);
  // 拓扑线框叠加层独立置于导出组外，避免 exportGLB 导出多余网格并免除射线拾取干扰
  let wireframeOverlay = false;
  const wireOverlayGroup = new THREE.Group();
  wireOverlayGroup.visible = false;
  scene.add(wireOverlayGroup);
  const wireframeOverlayMaterial = new THREE.MeshBasicMaterial({
    color: 0xf4a27e, wireframe: true, transparent: true, opacity: 0.36,
    depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
  });
  const grid = new THREE.GridHelper(6, 30, 0x33353c, 0x1c1e24); grid.position.y = -.01; grid.material.transparent = true; grid.material.opacity = .45; scene.add(grid);
  let model, pending, layers = [], redoStack = [], selectedChannel = 'color', renderMode = 'MAT', busy = false;
  let emissiveStrength = 2;
  let records = [], meshes = [], previewMaterials = [], normalStrength = 1, modelName = '演示角色';
  // While a generated image waits for projection, the viewport renders from its snapshot camera.
  let viewLock = null, lockedCamera = null, lockedKey = '';
  let geoDepthRange = { near: 0.1, far: 10 };
  // Section cut {axis, keep, offset}: the removed half is hidden in the view, in generation snapshots and in the bake.
  let cut = null, activePlane = null;
  const shadeOptions = { on: true, cavity: .55, edge: .35, opacity: 1 };
  // glTF UVs put v=0 at the TOP of the image; workbench canvases put v=1 on the first row (flipY=true).
  // Standalone PNGs must follow the model's own convention, or DCC tools map them upside down.
  let uvDown = false;
  // ORM = R ambient occlusion, G roughness, B metalness (glTF layout). Zones assign roughness/metalness per colour cluster.
  let zones = null; const ormOptions = { size: 4096, aoStrength: 1, useZones: true, zoneStrength: .85, wear: .5 };
  // Measured on two bronze models: 1.3 crushed eye sockets and carving grooves to black; 0.6 keeps depth.
  ormOptions.aoStrength = .6;
  const history = [];
  const shadow = new THREE.Mesh(new THREE.CircleGeometry(1, 64), new THREE.MeshBasicMaterial({ color: 0x050608, transparent: true, opacity: .55 }));
  shadow.rotation.x = -Math.PI / 2; shadow.position.y = -.005; scene.add(shadow);
  function resize() {
    // Canvas fills the padding box (inset:0); the border-box rect would stretch the image by the border width.
    const r = { width: container.clientWidth, height: container.clientHeight }; if (!r.width || !r.height) return;
    renderer.setSize(r.width, r.height);
    perspective.aspect = r.width / r.height; perspective.updateProjectionMatrix();
    const baseHalfH = Number.isFinite(orthographic.top) && orthographic.top > 0 ? orthographic.top : 1.2;
    const height = baseHalfH / (orthographic.zoom || 1);
    orthographic.left = -height * perspective.aspect; orthographic.right = height * perspective.aspect;
    orthographic.top = height; orthographic.bottom = -height; orthographic.zoom = 1; orthographic.updateProjectionMatrix();
  }
  const observer = new ResizeObserver(resize); observer.observe(container); resize();
  function emit() { onChange(); container.dispatchEvent(new CustomEvent('workbench-change')); }
  let compareOriginal = false;
  function collectReferencedLayerCanvases() {
    const live = new Set();
    const mark = stack => {
      for (const layer of stack || []) {
        for (const entry of layer?.entries || []) {
          if (entry?.canvas) live.add(entry.canvas);
        }
      }
    };
    mark(layers);
    for (const snap of history) mark(snap);
    for (const snap of redoStack) mark(snap);
    return live;
  }
  /** 回收已被历史栈淘汰且不再被引用的 4K 离屏画布，防止连续烘焙叠加显存溢出。 */
  function reclaimUnusedCanvases(candidates = []) {
    if (!candidates?.length) return;
    const live = collectReferencedLayerCanvases();
    for (const item of candidates) {
      const list = Array.isArray(item?.entries) ? item.entries : [item];
      for (const entry of list) {
        const c = entry?.canvas;
        if (c && !live.has(c) && (c.width || c.height)) c.width = c.height = 0;
      }
    }
  }
  function pushHistory() {
    history.push(layers.map(l => ({ ...l })));
    const evicted = [];
    while (history.length > 8) evicted.push(...history.shift());
    const droppedRedo = redoStack.flat();
    redoStack = [];
    reclaimUnusedCanvases([...evicted, ...droppedRedo]);
  }
  /** 将当前主光、补光与开关状态实时同步至所有泪腺水膜高光材质。 */
  function syncTearlineLightUniforms(overrideUnlit = null) {
    const info = {
      keyPosition: key.position,
      keyColor: key.color,
      fillPosition: fill.position,
      fillColor: fill.color,
      intensity: lightState.intensity,
      unlit: overrideUnlit == null ? lightState.unlit : overrideUnlit,
    };
    records.forEach(r => {
      if (r.material?.userData?.isEyeTearline) updateEyeTearlineLights(r.material, info);
      if (r.original?.userData?.isEyeTearline) updateEyeTearlineLights(r.original, info);
    });
  }
  function setRender(mode) {
    renderMode = mode; previewMaterials.forEach(m => m.dispose()); previewMaterials = [];
    meshes.forEach(mesh => {
      const rs = records.filter(r => r.mesh === mesh);
      const materials = rs.map(r => {
        const active = compareOriginal ? r.original : r.material;
        if (mode === 'WIR') { const m = new THREE.MeshBasicMaterial({ color: 0xe99078, wireframe: true }); previewMaterials.push(m); return m; }
        // 程序化 UV Ramp 眼部 AO 正片叠底材质：在非线框模式下保持原样，避免被纯色材质破坏透明遮蔽效果
        if (active.userData?.isEyeAoRamp) return active;
        if (active.userData?.isEyeTearline) {
          updateEyeTearlineLights(active, {
            keyPosition: key.position,
            keyColor: key.color,
            fillPosition: fill.position,
            fillColor: fill.color,
            intensity: lightState.intensity,
            unlit: mode === 'FLA' || lightState.unlit,
          });
          return active;
        }
        if (mode === 'NOR') { const m = new THREE.MeshNormalMaterial({ normalMap: active.normalMap, normalScale: active.normalScale?.clone() || new THREE.Vector2(1, 1) }); previewMaterials.push(m); return m; }
        if (mode === 'ROU' || mode === 'MET') {
          // 以灰度预览单个 ORM 通道：白色 = 粗糙 / 金属
          const tex = compareOriginal ? (active.roughnessMap || active.metalnessMap) : (r.ormTexture || active.roughnessMap || active.metalnessMap);
          const ch = mode === 'ROU' ? 1 : 2, flat = mode === 'ROU' ? (active.roughness ?? 1.0) : (active.metalness ?? 0.0);
          const m = new THREE.ShaderMaterial({ uniforms: { map: { value: tex || null }, hasMap: { value: !!tex }, ch: { value: ch }, uFlat: { value: flat }, flipV: { value: !!(tex && tex.flipY === false) } },
            vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
            fragmentShader: 'uniform sampler2D map; uniform bool hasMap; uniform int ch; uniform float uFlat; varying vec2 vUv; void main(){ float v = uFlat; if (hasMap) { vec4 t = texture2D(map, vUv); v = (ch == 1 ? t.g : t.b) * (ch == 1 ? 1.0 : 1.0); } gl_FragColor = vec4(vec3(v), 1.0); }',
            side: active.side });
          previewMaterials.push(m); return m;
        }
        if (mode === 'FLA') { const m = new THREE.MeshBasicMaterial({ map: active.map, color: active.color, side: active.side, transparent: active.transparent, opacity: active.opacity, alphaTest: active.alphaTest }); previewMaterials.push(m); return m; }
        if (mode === 'GEO_NORMAL') {
          const m = new THREE.ShaderMaterial({
            side: active.side,
            clipping: true,
            vertexShader: `
              #include <clipping_planes_pars_vertex>
              varying vec3 vNormView;
              void main() {
                vNormView = normalize(normalMatrix * normal);
                vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
                #include <clipping_planes_vertex>
                gl_Position = projectionMatrix * mvPosition;
              }
            `,
            fragmentShader: `
              #include <clipping_planes_pars_fragment>
              varying vec3 vNormView;
              void main() {
                #include <clipping_planes_fragment>
                vec3 n = normalize(vNormView);
                if (!gl_FrontFacing) n = -n;
                gl_FragColor = vec4(n * 0.5 + 0.5, 1.0);
              }
            `,
          });
          previewMaterials.push(m);
          return m;
        }
        if (mode === 'GEO_DEPTH') {
          const m = new THREE.ShaderMaterial({
            side: active.side,
            clipping: true,
            uniforms: {
              uNear: { value: geoDepthRange.near },
              uFar: { value: geoDepthRange.far },
            },
            vertexShader: `
              #include <clipping_planes_pars_vertex>
              varying float vCamDist;
              void main() {
                vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
                vCamDist = -mvPosition.z;
                #include <clipping_planes_vertex>
                gl_Position = projectionMatrix * mvPosition;
              }
            `,
            fragmentShader: `
              #include <clipping_planes_pars_fragment>
              uniform float uNear;
              uniform float uFar;
              varying float vCamDist;
              void main() {
                #include <clipping_planes_fragment>
                float span = max(uFar - uNear, 1e-4);
                float d = 1.0 - clamp((vCamDist - uNear) / span, 0.0, 1.0);
                float outVal = mix(0.18, 1.0, d);
                gl_FragColor = vec4(vec3(outVal), 1.0);
              }
            `,
          });
          previewMaterials.push(m);
          return m;
        }
        if (mode === 'GUIDE' || mode === 'GUIDE_CLAY') {
          const isClay = mode === 'GUIDE_CLAY';
          const m = new THREE.MeshLambertMaterial({
            map: isClay ? null : active.map,
            normalMap: active.normalMap || null,
            normalScale: active.normalScale ? active.normalScale.clone() : new THREE.Vector2(1, 1),
            color: isClay ? 0xd8ccc6 : active.color,
            side: active.side,
            transparent: active.transparent,
            opacity: active.opacity,
            alphaTest: active.alphaTest,
          });
          previewMaterials.push(m);
          return m;
        }
        return active;
      });
      mesh.material = mesh.userData.workbenchMulti ? materials : materials[0];
    });
    applyClip();
  }
  /** 切换「原贴图对比」模式，便于一键对照导入时的原始贴图与当前绘制结果。 */
  function setCompareOriginal(on) {
    compareOriginal = !!on;
    setRender(renderMode);
    return compareOriginal;
  }
  /** 将拓扑线框叠加层同步到当前真实可见网格矩阵，兼容旋转、拼装位移与显隐状态。 */
  function syncWireframeOverlay() {
    if (!wireOverlayGroup.visible) return;
    for (const ov of wireOverlayGroup.children) {
      const src = ov.userData.sourceMesh;
      if (!src) continue;
      ov.visible = !!src.visible;
      src.updateWorldMatrix(true, false);
      ov.matrix.copy(src.matrixWorld);
    }
  }
  /** 按当前模型网格列表重建拓扑线框覆盖对象。 */
  function rebuildWireframeOverlay() {
    wireOverlayGroup.clear();
    for (const mesh of meshes) {
      const ov = mesh.isSkinnedMesh
        ? new THREE.SkinnedMesh(mesh.geometry, wireframeOverlayMaterial)
        : new THREE.Mesh(mesh.geometry, wireframeOverlayMaterial);
      if (mesh.isSkinnedMesh) ov.bind(mesh.skeleton, mesh.bindMatrix);
      ov.matrixAutoUpdate = false;
      ov.frustumCulled = false;
      ov.raycast = () => {};
      ov.userData.sourceMesh = mesh;
      wireOverlayGroup.add(ov);
    }
    wireOverlayGroup.visible = wireframeOverlay && meshes.length > 0;
    syncWireframeOverlay();
  }
  /** 开关模型表面拓扑网格线框叠加预览。 */
  function setWireframeOverlay(on) {
    wireframeOverlay = !!on;
    wireOverlayGroup.visible = wireframeOverlay && meshes.length > 0;
    if (wireframeOverlay && wireOverlayGroup.children.length !== meshes.length) {
      rebuildWireframeOverlay();
    } else {
      syncWireframeOverlay();
    }
    return wireframeOverlay;
  }
  function currentPlane() {
    if (!cut || !model) return null;
    const box = new THREE.Box3().setFromObject(group), center = box.getCenter(new THREE.Vector3()), half = box.getSize(new THREE.Vector3()).multiplyScalar(.5);
    const normal = new THREE.Vector3(); normal[cut.axis] = cut.keep;
    const point = center.clone(); point[cut.axis] += cut.offset * half[cut.axis];
    // Three.js keeps the side where normal·p + constant ≥ 0, i.e. the `keep` half.
    return new THREE.Plane().setFromNormalAndCoplanarPoint(normal, point);
  }
  function applyClip() {
    activePlane = currentPlane(); const planes = activePlane ? [activePlane] : null;
    [...records.flatMap(r => [r.material, r.original]), ...previewMaterials, wireframeOverlayMaterial].forEach(m => { m.clippingPlanes = planes; m.needsUpdate = true; });
  }
  function setCut(next) {
    assertUnlocked();
    cut = next ? { axis: ['x', 'y', 'z'].includes(next.axis) ? next.axis : 'x', keep: next.keep < 0 ? -1 : 1, offset: Math.max(-.95, Math.min(.95, Number(next.offset) || 0)) } : null;
    applyClip(); emit(); return cut && { ...cut };
  }
  function getParts() {
    return meshes.map((m, i) => ({ id: m.uuid, name: m.name || m.parent?.name || `部件 ${i + 1}`, visible: m.visible, locked: !!m.userData.paintLocked, uv: !!m.geometry.attributes.uv, tris: Math.round((m.geometry.index?.count ?? m.geometry.attributes.position.count) / 3) }));
  }
  function setPartVisible(id, visible) { assertUnlocked(); const m = meshes.find(x => x.uuid === id); if (m) { m.visible = !!visible; emit(); } }
  /** 锁定/解锁部件贴图：锁定后仍参与显示与截图对齐，但投射/UV细化不会覆盖其已有贴图（保护高精五官等）。 */
  function setPartLocked(id, locked) { assertUnlocked(); const m = meshes.find(x => x.uuid === id); if (m) { m.userData.paintLocked = !!locked; emit(); } }
  /** 将当前相机平滑对焦到所有可见部件的中心与合适距离，便于单独编辑局部部件。 */
  function focusVisible() {
    assertUnlocked();
    const { center, radius } = modelBounds();
    if (!Number.isFinite(radius) || radius < 1e-6) return;
    const dir = camera.position.clone().sub(controls.target);
    if (dir.lengthSq() < 1e-6) dir.set(0, 0.08, 1);
    dir.normalize();
    const dist = Math.max(0.45, radius * 2.8);
    controls.target.copy(center);
    camera.position.copy(center).addScaledVector(dir, dist);
    if (camera.isOrthographicCamera) { camera.zoom = Math.max(0.5, 1.35 / Math.max(radius, 0.1)); resize(); }
    camera.lookAt(center);
    controls.update();
  }
  function soloPart(id) { assertUnlocked(); meshes.forEach(m => { m.visible = m.uuid === id; }); focusVisible(); emit(); }
  function showAllParts() { assertUnlocked(); meshes.forEach(m => { m.visible = true; }); fitView(); emit(); }
  // Bake inputs come from the snapshot, so changing the cut or hiding parts after generating cannot shift the projection.
  function bakeMeshes(snapshot) {
    const hidden = snapshot?.hidden, list = meshes.filter(m => hidden ? !hidden.includes(m.uuid) : m.visible);
    if (!list.length) throw new Error('所有部件都已隐藏，没有可以投射的表面。');
    const writable = list.filter(m => !m.userData.paintLocked);
    if (!writable.length) throw new Error('所有可见部件都已锁定贴图，请先解锁需要上色的部件。');
    return writable;
  }
  const bakeClip = snapshot => snapshot && 'clip' in snapshot ? snapshot.clip : activePlane?.clone() ?? null;
  // OrbitControls keeps damping inertia in private deltas; zeroing them stops the camera exactly where it is.
  function freezeControls() {
    controls._sphericalDelta?.set(0, 0, 0); controls._panOffset?.set(0, 0, 0);
    if ('_scale' in controls) controls._scale = 1;
    controls.enabled = false;
  }
  function releaseControls() { if (!viewLock) controls.enabled = true; }
  // Square generation frame = centred min(width, height) square of the viewport, in CSS pixels.
  function getFrameRect() {
    const r = { width: container.clientWidth, height: container.clientHeight }, size = Math.min(r.width, r.height);
    return { x: (r.width - size) / 2, y: (r.height - size) / 2, size, width: r.width, height: r.height };
  }
  // Widen the square snapshot camera to the viewport so its frustum lands exactly on the centred square.
  function framedCamera(source) {
    const { width, height } = renderer.getSize(new THREE.Vector2()), key = `${width}x${height}`;
    if (lockedCamera && lockedKey === key) return lockedCamera;
    const aspect = width / height, cam = source.clone();
    if (cam.isPerspectiveCamera) {
      cam.aspect = aspect;
      if (aspect < 1) cam.fov = THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(source.fov) / 2) / aspect));
    } else {
      const cx = (source.left + source.right) / 2;
      const cy = (source.top + source.bottom) / 2;
      const half = (source.top - source.bottom) / 2;
      const w = aspect >= 1 ? half * aspect : half, h = aspect >= 1 ? half : half / aspect;
      Object.assign(cam, { left: cx - w, right: cx + w, top: cy + h, bottom: cy - h });
    }
    cam.updateProjectionMatrix(); cam.updateMatrixWorld();
    lockedCamera = cam; lockedKey = key; return cam;
  }
  function lockView(snapshot) {
    if (!snapshot?.camera) return;
    freezeControls(); viewLock = snapshot; lockedCamera = null;
    container.classList.add('view-locked');
  }
  function unlockView() {
    if (!viewLock) return;
    // The live camera never moved while locked, so controls resume from the generation pose.
    viewLock = null; lockedCamera = null; controls.enabled = true;
    container.classList.remove('view-locked');
  }
  function assertUnlocked() { if (viewLock) throw new Error('视角已锁定在生成角度。请先投射，或点击“解除锁定”。'); }
  function fitView() {
    assertUnlocked();
    controls.target.set(0, .95, 0); camera.position.set(0, 1.05, 3.7); camera.lookAt(controls.target);
    orthographic.top = 1.2; orthographic.bottom = -1.2; orthographic.zoom = 1;
    resize();
    controls.update();
  }
  function disposeModel() {
    const allLayerSnapshots = [...layers, ...history.flat(), ...redoStack.flat()];
    wireOverlayGroup.clear();
    group.clear();
    records.forEach(r => {
      r.ormPaint = null;
      r.canvasTexture?.dispose(); r.normalTexture?.dispose(); r.ormTexture?.dispose(); r.emissiveTexture?.dispose();
      for (const key of ['colorCanvas', 'normalCanvas', 'emissiveCanvas', 'ormCanvas', 'aoCanvas', 'shadeCanvas', 'ormBase']) {
        if (r[key] && typeof r[key].width === 'number') { r[key].width = r[key].height = 0; }
        r[key] = null;
      }
      r.material.dispose();
    });
    meshes.forEach(m => m.geometry.dispose()); previewMaterials.forEach(m => m.dispose());
    previewMaterials = []; records = []; meshes = []; layers = []; history.length = 0; redoStack = [];
    for (const layer of allLayerSnapshots) {
      for (const entry of layer?.entries || []) {
        if (entry?.canvas) entry.canvas.width = entry.canvas.height = 0;
      }
    }
  }
  let fitTransform = { center: new THREE.Vector3(), scale: 1 };
  // 记录每个可独立拼装/调比例的部件组（主模型 + 后续追加的独立部件）
  let assemblyParts = [];
  function registerObjectMeshes(obj, fallbackPrefix = '', assemblyId = null) {
    let added = 0;
    const isUvDown = obj.userData?.workbenchUVDown ?? uvDown;
    obj.traverse(mesh => {
      if (!mesh.isMesh) return;
      if (fallbackPrefix && (!mesh.name || /^tripo_node_[0-9a-f-]{12,}$/i.test(mesh.name))) mesh.name = added ? `${fallbackPrefix}_${added + 1}` : fallbackPrefix;
      if (assemblyId) mesh.userData.assemblyId = assemblyId;
      if (mesh.geometry.attributes.uv && mesh.geometry.attributes.normal && !mesh.geometry.attributes.tangent && mesh.geometry.index) {
        mesh.geometry.computeTangents();
        // glTF(uvDown) 中 computeTangents() 得到的副切线 B 指向 +v（向下），翻转 tangent.w 使 B 指向世界 +Y 与官方 glTF 规范一致
        if (isUvDown && mesh.geometry.attributes.tangent) {
          const tAttr = mesh.geometry.attributes.tangent;
          for (let i = 0; i < tAttr.count; i++) tAttr.setW(i, -tAttr.getW(i));
          tAttr.needsUpdate = true;
        }
        const old = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        old.forEach(m => { if (m.normalScale?.y < 0) m.normalScale.y = Math.abs(m.normalScale.y); });
      }
      mesh.userData.flipNormalScaleY = Boolean(isUvDown && !mesh.geometry.attributes.tangent);
      meshes.push(mesh); mesh.userData.workbenchMulti = Array.isArray(mesh.material);
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      mats.forEach((original, index) => {
        const eyePart = classifyMetaHumanEyePart(mesh.name, original?.name);
        let material;
        if (eyePart === 'ao_shell') {
          material = createEyeAoRampMaterial(THREE);
          mesh.renderOrder = 10;
        } else if (eyePart === 'tearline') {
          material = createEyeTearlineMaterial(THREE);
          updateEyeTearlineLights(material, {
            keyPosition: key.position,
            keyColor: key.color,
            fillPosition: fill.position,
            fillColor: fill.color,
            intensity: lightState.intensity,
            unlit: lightState.unlit,
          });
          mesh.renderOrder = 11;
        } else {
          material = original.isMeshStandardMaterial ? original.clone() : new THREE.MeshStandardMaterial({ color: original.color || 0xc5c2bc, map: original.map, roughness: .65, side: original.side });
          if (eyePart === 'eyelashes') {
            material.transparent = true;
            material.depthWrite = false;
            mesh.renderOrder = 12;
          }
        }
        records.push({ key: `${mesh.uuid}:${index}`, mesh, index, original: material.clone(), material, uv: !!mesh.geometry.attributes.uv, colorCanvas: null, normalCanvas: null, ormCanvas: null, ormTexture: null, aoCanvas: null, ormBase: null, zoneLabels: null });
      });
      added++;
    });
    return added;
  }
  function fit(obj, name) {
    unlockView(); disposeModel(); group.rotation.set(0, 0, 0); cut = null; activePlane = null; zones = null; assemblyParts = []; model = obj; modelName = name;
    uvDown = !!obj.userData.workbenchUVDown;
    const box = new THREE.Box3().setFromObject(obj), size = box.getSize(new THREE.Vector3()), center = box.getCenter(new THREE.Vector3());
    if (!Number.isFinite(size.length()) || size.length() < 1e-8) throw new Error('模型没有可显示的网格。');
    const scale = 1.85 / Math.max(size.x, size.y, size.z);
    fitTransform = { center: center.clone(), scale };
    const root = new THREE.Group();
    root.name = name;
    obj.position.sub(center); obj.scale.multiplyScalar(scale); obj.position.multiplyScalar(scale); obj.position.y += .95;
    root.add(obj);
    group.add(root); root.updateMatrixWorld(true);
    const id = root.uuid;
    assemblyParts.push({ id, name, root, isMain: true, fileName: name, sourceBlob: null, scale: 1, x: 0, y: 0, z: 0, rotY: 0 });
    registerObjectMeshes(obj, name, id);
    fitView(); setRender(renderMode); rebuildWireframeOverlay(); emit();
    const missing = meshes.filter(m => !m.geometry.attributes.uv).length;
    if (missing) notify(`${missing} 个网格没有 UV，无法烘焙，请先展开 UV。`, true);
  }
  const toStableBlob = async file => (file instanceof Blob ? new Blob([await file.arrayBuffer()], { type: file.type || 'application/octet-stream' }) : null);
  async function parseModelFile(file) {
    if (busy) throw new Error('请等当前操作完成。');
    if (file.size > 500 * 1024 * 1024) throw new Error('模型超过 500 MB，请先简化后再导入。');
    const extension = file.name.split('.').pop().toLowerCase();
    if (!['glb', 'obj', 'fbx'].includes(extension)) throw new Error('请使用内嵌贴图的 GLB，或带 UV 的 OBJ / FBX。');
    const url = URL.createObjectURL(file);
    try {
      const object = extension === 'obj' ? await new OBJLoader().loadAsync(url) : extension === 'fbx' ? await new FBXLoader().loadAsync(url) : (await new GLTFLoader().loadAsync(url)).scene;
      object.userData.workbenchUVDown = extension === 'glb';
      if (extension === 'obj') object.traverse(m => { if (m.isMesh) m.material = new THREE.MeshStandardMaterial({ color: 0xc5c2bc, roughness: .65 }); });
      return object;
    } finally { URL.revokeObjectURL(url); }
  }
  async function loadFile(file) {
    try {
      const sourceBlob = await toStableBlob(file);
      const object = await parseModelFile(file);
      fit(object, file.name.replace(/\.[^.]+$/, ''));
      if (assemblyParts[0]) {
        assemblyParts[0].fileName = file.name;
        assemblyParts[0].sourceBlob = sourceBlob;
      }
      notify(`已导入 ${file.name}`); return true;
    } catch (error) { notify(`模型导入失败：${error.message}`, true); return false; }
  }
  /** 追加独立部件模型用于拼装：自动居中归一化到自身枢轴，支持独立调比例、位移与旋转。 */
  async function appendFile(file) {
    if (!model) return loadFile(file);
    assertUnlocked();
    try {
      const sourceBlob = await toStableBlob(file);
      const object = await parseModelFile(file);
      const partName = file.name.replace(/\.[^.]+$/, '');
      const box = new THREE.Box3().setFromObject(object), size = box.getSize(new THREE.Vector3()), center = box.getCenter(new THREE.Vector3());
      if (!Number.isFinite(size.length()) || size.length() < 1e-8) throw new Error('追加的文件中没有可显示的网格。');
      // 将新部件居中到自身几何中心并归一化到 0.65m 初始尺寸（方便直接看出并拉滑块调比例）
      const initScale = 0.65 / Math.max(size.x, size.y, size.z);
      object.position.sub(center); object.scale.multiplyScalar(initScale); object.position.multiplyScalar(initScale);
      const pivot = new THREE.Group();
      pivot.name = `${partName}_pivot`;
      pivot.add(object);
      const mainRotY = assemblyParts.find(p => p.isMain)?.root?.rotation?.y || 0;
      const defaultRotDeg = Math.round(THREE.MathUtils.radToDeg(mainRotY));
      pivot.rotation.y = mainRotY;
      const root = new THREE.Group();
      root.name = partName;
      root.position.set(0, 1.35, 0);
      root.add(pivot);
      group.add(root);
      root.updateMatrixWorld(true);
      const id = root.uuid;
      const added = registerObjectMeshes(object, partName, id);
      if (!added) { group.remove(root); throw new Error('追加的文件中没有可显示的网格。'); }
      assemblyParts.push({ id, name: partName, root, pivot, isMain: false, fileName: file.name, sourceBlob, mirroredFromId: null, scale: 1, scaleZ: 1, trimBottom: 0, x: 0, y: 1.35, z: 0, rotX: 0, rotY: defaultRotDeg, rotZ: 0 });
      setRender(renderMode);
      rebuildWireframeOverlay();
      emit();
      notify(`已追加部件「${partName}」，可在左侧调整比例、厚度、位置和朝向。`);
      return id;
    } catch (error) { notify(`追加部件失败：${error.message}`, true); return false; }
  }
  /** 无损裁切部件底部多余接口（如独立头部的宽锁骨底座），真正过滤三角形索引并支持实时还原。 */
  function applyPartTrimBottom(part, ratio) {
    const r = Math.max(0, Math.min(0.45, Number(ratio) || 0));
    part.trimBottom = r;
    const partMeshes = meshes.filter(m => m.userData.assemblyId === part.id);
    for (const m of partMeshes) {
      const g = m.geometry;
      const pos = g.attributes.position;
      if (!pos) continue;
      if (!m.userData.origTrimIndex) {
        const idxArr = g.index ? new Uint32Array(g.index.array) : Uint32Array.from({ length: pos.count }, (_, i) => i);
        let minY = Infinity, maxY = -Infinity;
        for (let i = 0; i < pos.count; i++) { const y = pos.getY(i); if (y < minY) minY = y; if (y > maxY) maxY = y; }
        m.userData.origTrimIndex = idxArr;
        m.userData.origTrimGroups = g.groups.map(gr => ({ ...gr }));
        m.userData.origTrimYBounds = [minY, maxY];
      }
      const orig = m.userData.origTrimIndex;
      if (r <= 1e-4) {
        g.setIndex(new THREE.BufferAttribute(orig, 1));
        g.clearGroups();
        for (const gr of m.userData.origTrimGroups) g.addGroup(gr.start, gr.count, gr.materialIndex);
        continue;
      }
      const [minY, maxY] = m.userData.origTrimYBounds;
      const cutY = minY + (maxY - minY) * r;
      const groups = m.userData.origTrimGroups.length ? m.userData.origTrimGroups : [{ start: 0, count: orig.length, materialIndex: 0 }];
      const kept = [];
      const nextGroups = [];
      for (const gr of groups) {
        const start = kept.length;
        for (let t = gr.start; t < gr.start + gr.count; t += 3) {
          const a = orig[t], b = orig[t + 1], c = orig[t + 2];
          if ((pos.getY(a) + pos.getY(b) + pos.getY(c)) / 3 >= cutY) {
            kept.push(a, b, c);
          }
        }
        if (kept.length > start && m.userData.origTrimGroups.length) {
          nextGroups.push({ start, count: kept.length - start, materialIndex: gr.materialIndex });
        }
      }
      g.setIndex(new THREE.BufferAttribute(new Uint32Array(kept), 1));
      g.clearGroups();
      for (const gr of nextGroups) g.addGroup(gr.start, gr.count, gr.materialIndex);
    }
    rebuildWireframeOverlay();
  }
  function getAssemblyParts() {
    return assemblyParts.map(({ id, name, isMain, scale, scaleZ = 1, trimBottom = 0, x, y, z, rotX = 0, rotY = 0, rotZ = 0 }) => ({ id, name, isMain, scale, scaleZ, trimBottom, x, y, z, rotX, rotY, rotZ }));
  }
  /** 调整指定拼装部件的比例、前后厚度（世界 Z 轴）、底部接口裁切、位置或三轴贴合旋转。 */
  function setAssemblyTransform(id, patch = {}) {
    assertUnlocked();
    const part = assemblyParts.find(p => p.id === id);
    if (!part) return null;
    if (patch.scale != null) part.scale = Math.max(0.05, Math.min(3.5, Number(patch.scale) || 1));
    if (patch.scaleZ != null) part.scaleZ = Math.max(0.5, Math.min(2.0, Number(patch.scaleZ) || 1));
    if (patch.x != null) part.x = Math.max(-2.5, Math.min(2.5, Number(patch.x) || 0));
    if (patch.y != null) part.y = Math.max(-1.0, Math.min(3.0, Number(patch.y) || 0));
    if (patch.z != null) part.z = Math.max(-2.5, Math.min(2.5, Number(patch.z) || 0));
    if (patch.rotX != null) part.rotX = Math.max(-90, Math.min(90, Number(patch.rotX) || 0));
    if (patch.rotY != null) part.rotY = Math.max(-180, Math.min(180, Number(patch.rotY) || 0));
    if (patch.rotZ != null) part.rotZ = Math.max(-90, Math.min(90, Number(patch.rotZ) || 0));
    if (patch.trimBottom != null) applyPartTrimBottom(part, patch.trimBottom);
    const sz = part.scaleZ ?? 1, rx = part.rotX ?? 0, rz = part.rotZ ?? 0;
    part.root.scale.set(part.scale, part.scale, part.scale * sz);
    part.root.position.set(part.x, part.y, part.z);
    if (part.pivot) {
      part.root.rotation.set(THREE.MathUtils.degToRad(rx), 0, THREE.MathUtils.degToRad(rz));
      part.pivot.rotation.y = THREE.MathUtils.degToRad(part.rotY);
    } else {
      part.root.rotation.set(THREE.MathUtils.degToRad(rx), THREE.MathUtils.degToRad(part.rotY), THREE.MathUtils.degToRad(rz));
    }
    part.root.updateMatrixWorld(true);
    return { id: part.id, scale: part.scale, scaleZ: sz, trimBottom: part.trimBottom ?? 0, x: part.x, y: part.y, z: part.z, rotX: rx, rotY: part.rotY, rotZ: rz };
  }
  /** 一键将指定部件底面贴齐主模型顶部中心（拼装头部、顶饰时最常用）。 */
  function snapAssemblyToTop(id) {
    assertUnlocked();
    const main = assemblyParts.find(p => p.isMain);
    const part = assemblyParts.find(p => p.id === id);
    if (!main || !part || part.isMain) return null;
    const mainBox = new THREE.Box3().setFromObject(main.root);
    const partBox = new THREE.Box3().setFromObject(part.root);
    const mainCenter = mainBox.getCenter(new THREE.Vector3());
    const partHalfY = (partBox.max.y - partBox.min.y) / 2;
    return setAssemblyTransform(id, { x: mainCenter.x, y: mainBox.max.y + partHalfY - 0.02, z: mainCenter.z });
  }
  /** 标准装备插槽一键吸附：优先读取主模型真实骨骼（Mixamo/UE5/Unity/Rigify/CC），无骨骼则按标准人形比例自动定位。 */
  function snapAssemblyToSocket(id, socket) {
    assertUnlocked();
    const main = assemblyParts.find(p => p.isMain);
    const part = assemblyParts.find(p => p.id === id);
    if (!main || !part || part.isMain) return null;
    const mainBox = new THREE.Box3().setFromObject(main.root);
    const size = mainBox.getSize(new THREE.Vector3());
    const center = mainBox.getCenter(new THREE.Vector3());
    const H = Math.max(0.5, size.y), D = Math.max(0.15, size.z);
    // 兼容主流骨骼命名规范（按优先级数组：肩甲优先吸附大臂肩关节 UpperArm/LeftArm，其次再回退锁骨 Shoulder/Clavicle）
    const BONE_PATTERNS = {
      head: [/(?:^|[:_\-\s])head(?:$|[:_\-\s])/i],
      shoulderL: [
        /(?:left|l)[_\-\s.]*(?:upperarm|arm)(?:$|[:_\-\s])/i,
        /(?:upperarm|arm)[_\-\s.]*l$/i,
        /(?:left|l)[_\-\s.]*(?:shoulder|clavicle)/i,
        /(?:shoulder|clavicle)[_\-\s.]*l$/i,
      ],
      chest: [/(?:spine.?2|upperchest|chest)(?:$|[:_\-\s])/i],
      waist: [/(?:hips|pelvis|spine)(?:$|[:_\-\s])/i],
      wristL: [/(?:left|l)[_\-\s.]*(?:forearm|lowerarm|wrist)/i, /(?:forearm|lowerarm|wrist)[_\-\s.]*l$/i],
      handR: [/(?:right|r)[_\-\s.]*hand/i, /hand[_\-\s.]*r$/i],
    };
    const bones = [];
    main.root.traverse(o => { if (o.isBone) bones.push(o); });
    const matchBone = pats => {
      if (!pats?.length) return null;
      for (const pat of pats) {
        const b = bones.find(x => pat.test(x.name || ''));
        if (b) {
          const wp = new THREE.Vector3();
          b.getWorldPosition(wp);
          return group.worldToLocal(wp);
        }
      }
      return null;
    };
    const bp = matchBone(BONE_PATTERNS[socket]);
    const presets = {
      head:      { x: bp?.x ?? center.x, y: bp ? bp.y + H * 0.04 : mainBox.max.y - H * 0.05, z: bp?.z ?? center.z, scale: (H * 0.22) / 0.65, rotX: 0, rotZ: 0 },
      shoulderL: { x: bp ? bp.x + H * 0.03 : center.x + H * 0.13, y: bp ? bp.y + H * 0.02 : mainBox.min.y + H * 0.82, z: bp?.z ?? center.z, scale: (H * 0.18) / 0.65, rotX: 0, rotZ: -10 },
      chest:     { x: bp?.x ?? center.x, y: bp?.y ?? (mainBox.min.y + H * 0.72), z: (bp?.z ?? center.z) + D * 0.28, scale: (H * 0.26) / 0.65, rotX: 0, rotZ: 0 },
      waist:     { x: bp?.x ?? center.x, y: bp?.y ?? (mainBox.min.y + H * 0.56), z: (bp?.z ?? center.z) + D * 0.25, scale: (H * 0.22) / 0.65, rotX: 0, rotZ: 0 },
      wristL:    { x: bp?.x ?? (center.x + H * 0.26), y: bp?.y ?? (mainBox.min.y + H * 0.58), z: bp?.z ?? center.z, scale: (H * 0.14) / 0.65, rotX: 0, rotZ: -35 },
      handR:     { x: bp?.x ?? (center.x - H * 0.34), y: bp?.y ?? (mainBox.min.y + H * 0.48), z: bp?.z ?? center.z, scale: (H * 0.38) / 0.65, rotX: 0, rotZ: 0 },
    };
    const p = presets[socket];
    if (!p) return null;
    const res = setAssemblyTransform(id, p);
    notify(`已按${bp ? '模型骨骼' : '标准人形比例'}吸附到「${{ head: '头部', shoulderL: '左肩', chest: '胸前', waist: '腰间', wristL: '左腕', handR: '右手' }[socket]}」，可继续微调贴合。`);
    return { ...res, usedBone: !!bp };
  }
  /** 左右镜像复制一个拼装部件（翻转顶点 X 与三角形绕序，确保导进 UE5/Unity 无负缩放法线翻转问题）。 */
  function mirrorAssemblyPart(id) {
    assertUnlocked();
    const part = assemblyParts.find(p => p.id === id && !p.isMain);
    if (!part) throw new Error('请先选择一个已追加的部件再执行镜像复制。');
    const cloneRoot = new THREE.Group();
    const mirrorName = `${part.name}_镜像`;
    cloneRoot.name = mirrorName;
    const srcObject = (part.pivot ? part.pivot.children[0] : part.root.children[0]);
    const inner = srcObject?.clone(true);
    if (!inner) throw new Error('该部件没有可复制的网格。');
    inner.traverse(m => {
      if (!m.isMesh) return;
      const g = m.geometry.clone();
      const pos = g.attributes.position;
      for (let i = 0; i < pos.count; i++) pos.setX(i, -pos.getX(i));
      pos.needsUpdate = true;
      if (g.attributes.normal) {
        const n = g.attributes.normal;
        for (let i = 0; i < n.count; i++) n.setX(i, -n.getX(i));
        n.needsUpdate = true;
      }
      if (g.index) {
        const idx = g.index.array;
        for (let i = 0; i < idx.length; i += 3) { const t = idx[i + 1]; idx[i + 1] = idx[i + 2]; idx[i + 2] = t; }
        g.index.needsUpdate = true;
      } else {
        // 非索引几何体逐三角形交换第 2、3 顶点
        for (const attr of Object.values(g.attributes)) {
          const item = attr.itemSize;
          for (let i = 0; i < pos.count; i += 3) {
            for (let k = 0; k < item; k++) {
              const a = (i + 1) * item + k, b = (i + 2) * item + k;
              const tmp = attr.array[a]; attr.array[a] = attr.array[b]; attr.array[b] = tmp;
            }
          }
          attr.needsUpdate = true;
        }
      }
      g.deleteAttribute('tangent');
      m.geometry = g;
      m.material = Array.isArray(m.material) ? m.material.map(x => x.clone()) : m.material.clone();
      m.name = mirrorName;
    });
    inner.position.x = -inner.position.x;
    const clonePivot = new THREE.Group();
    clonePivot.name = `${mirrorName}_pivot`;
    clonePivot.add(inner);
    const next = { scale: part.scale, scaleZ: part.scaleZ ?? 1, trimBottom: 0, x: -part.x, y: part.y, z: part.z, rotX: part.rotX ?? 0, rotY: -part.rotY, rotZ: -(part.rotZ ?? 0) };
    clonePivot.rotation.y = THREE.MathUtils.degToRad(next.rotY);
    cloneRoot.add(clonePivot);
    cloneRoot.rotation.set(THREE.MathUtils.degToRad(next.rotX), 0, THREE.MathUtils.degToRad(next.rotZ));
    cloneRoot.scale.set(next.scale, next.scale, next.scale * next.scaleZ);
    cloneRoot.position.set(next.x, next.y, next.z);
    group.add(cloneRoot);
    cloneRoot.updateMatrixWorld(true);
    const newId = cloneRoot.uuid;
    registerObjectMeshes(inner, mirrorName, newId);
    assemblyParts.push({ id: newId, name: mirrorName, root: cloneRoot, pivot: clonePivot, isMain: false, fileName: null, sourceBlob: null, mirroredFromId: part.id, ...next });
    setRender(renderMode);
    rebuildWireframeOverlay();
    emit();
    notify(`已左右镜像复制「${mirrorName}」。`);
    return newId;
  }
  /** 移除一个已追加的拼装部件及其关联网格和记录。 */
  function removeAssemblyPart(id) {
    assertUnlocked();
    const idx = assemblyParts.findIndex(p => p.id === id && !p.isMain);
    if (idx < 0) return false;
    const [part] = assemblyParts.splice(idx, 1);
    group.remove(part.root);
    const removedMeshes = new Set(meshes.filter(m => m.userData.assemblyId === id));
    meshes = meshes.filter(m => !removedMeshes.has(m));
    records.filter(r => removedMeshes.has(r.mesh)).forEach(r => { r.canvasTexture?.dispose(); r.normalTexture?.dispose(); r.ormTexture?.dispose(); r.emissiveTexture?.dispose(); r.material.dispose(); });
    records = records.filter(r => !removedMeshes.has(r.mesh));
    removedMeshes.forEach(m => m.geometry.dispose());
    setRender(renderMode);
    rebuildWireframeOverlay();
    emit();
    return true;
  }
  function drawOriginal(record, channel, canvas) {
    const ctx = canvas.getContext('2d'); ctx.clearRect(0, 0, canvas.width, canvas.height);
    const map = channel === 'color' ? record.original.map : channel === 'emissive' ? record.original.emissiveMap : record.original.normalMap;
    ctx.fillStyle = channel === 'normal' ? '#8080ff' : channel === 'emissive' ? `#${(record.original.emissive || new THREE.Color(0)).getHexString()}` : `#${record.original.color.getHexString()}`;
    if(channel!=='color'||!map?.image)ctx.fillRect(0, 0, canvas.width, canvas.height);
    if (map?.image) {
      ctx.save();
      // GLTF textures use flipY=false; workbench canvases use canonical UV orientation.
      if (map.flipY === false) { ctx.translate(0, canvas.height); ctx.scale(1, -1); }
      ctx.drawImage(map.image, 0, 0, canvas.width, canvas.height); ctx.restore();
      if (channel === 'color' && record.original.color.getHex() !== 0xffffff) { ctx.globalCompositeOperation = 'multiply'; ctx.fillStyle = `#${record.original.color.getHexString()}`; ctx.fillRect(0, 0, canvas.width, canvas.height); ctx.globalCompositeOperation = 'source-over'; }
    }
  }
  function recompose({ channels = ['color', 'normal', 'emissive'], forceORM = false } = {}) {
    const chSet = Array.isArray(channels) ? channels : [channels];
    for (const record of records) {
      for (const channel of chSet) {
        const relevant = layers.filter(l => l.channel === channel && l.visible && l.entries.some(e => e.key === record.key));
        const shaded = channel === 'color' && record.shadeCanvas && shadeOptions.on;
        const materialSlot = { color: 'map', normal: 'normalMap', emissive: 'emissiveMap' }[channel];
        const canvasSlot = { color: 'colorCanvas', normal: 'normalCanvas', emissive: 'emissiveCanvas' }[channel];
        const textureSlot = { color: 'canvasTexture', normal: 'normalTexture', emissive: 'emissiveTexture' }[channel];
        if (!relevant.length && !shaded) {
          record.material[materialSlot] = record.original[materialSlot];
          if (channel === 'color') record.material.color.copy(record.original.color);
          if (channel === 'emissive') { record.material.emissive.copy(record.original.emissive || new THREE.Color(0)); record.material.emissiveIntensity = record.original.emissiveIntensity ?? 1; }
          record.material.needsUpdate = true; continue;
        }
        const size = Math.max(shaded ? record.shadeCanvas.width : 0, ...relevant.map(l => l.entries.find(e => e.key === record.key).canvas.width));
        const canvas = record[canvasSlot] || canvasOf(size); record[canvasSlot] = canvas;
        if (canvas.width !== size) canvas.width = canvas.height = size;
        drawOriginal(record, channel, canvas);
        const ctx = canvas.getContext('2d');
        for (const layer of relevant) {
          const entry = layer.entries.find(e => e.key === record.key);
          const gain = layer.normalGain ?? 1;
          const invertXY = !!layer.invertXY;
          const maskCanvas = channel === 'normal' ? (layer.maskEntries?.find(m => m.key === record.key)?.canvas || null) : null;
          if (channel === 'normal' && layer.blend) { blendDetailNormal(ctx, entry.canvas, size, layer.opacity, { gain, invertXY, maskCanvas }); continue; }
          if (channel === 'normal' && (gain !== 1 || invertXY || maskCanvas)) { drawAdjustedNormal(ctx, entry.canvas, size, layer.opacity, { gain, invertXY, maskCanvas }); continue; }
          ctx.globalAlpha = layer.opacity;
          ctx.drawImage(entry.canvas, 0, 0, size, size);
        }
        ctx.globalAlpha = 1;
        if (shaded) applyShade(ctx, record.shadeCanvas, size, shadeOptions.opacity);
        if(channel==='color' && (record.original.transparent || record.original.alphaTest>0) && record.original.map?.image){
          ctx.save();ctx.globalCompositeOperation='destination-in';
          if(record.original.map.flipY===false){ctx.translate(0,size);ctx.scale(1,-1);}
          ctx.drawImage(record.original.map.image,0,0,size,size);ctx.restore();
        }
        // A GPU texture keeps its first size; after switching 4K↔8K it must be rebuilt or the viewport keeps the old resolution.
        if (record[textureSlot] && record[textureSlot].userData.size !== size) { record[textureSlot].dispose(); record[textureSlot] = null; }
        if (!record[textureSlot]) {
          const texture = new THREE.CanvasTexture(canvas); texture.userData.size = size; texture.colorSpace = channel === 'normal' ? THREE.NoColorSpace : THREE.SRGBColorSpace;
          texture.flipY = true; texture.anisotropy = Math.min(renderer.capabilities.getMaxAnisotropy(), 8);
          record[textureSlot] = texture;
        }
        record[textureSlot].needsUpdate = true; record.material[materialSlot] = record[textureSlot];
        if (channel === 'color') record.material.color.set(0xffffff);
        if (channel === 'emissive') { record.material.emissive.set(0xffffff); record.material.emissiveIntensity = emissiveStrength; }
        if (channel === 'normal') { record.material.normalMapType = THREE.TangentSpaceNormalMap; record.material.normalScale.set(normalStrength, record.mesh.userData.flipNormalScaleY ? -normalStrength : normalStrength); }
        record.material.needsUpdate = true;
      }
    }
    // 普通投射/显隐切换时按需跳过无变化的 4K CPU ORM 合成，消除卡顿
    const needORM = forceORM || (chSet.includes('color') && !!(zones && ormOptions.useZones && ormOptions.wear > 0));
    if (needORM) records.forEach(composeORM);
    setRender(renderMode); emit();
  }
  function flipCanvas(canvas) {
    const t = canvasOf(canvas.width); t.height = canvas.height; t.getContext('2d').drawImage(canvas, 0, 0);
    const ctx = canvas.getContext('2d'); ctx.save(); ctx.setTransform(1, 0, 0, -1, 0, canvas.height); ctx.clearRect(0, 0, canvas.width, canvas.height); ctx.drawImage(t, 0, 0); ctx.restore(); t.width = t.height = 0;
  }
  /** 将源图或画布按 contain 比例无裁切绘制为指定尺寸缩略图。 */
  function thumbnail(source, size = 128) {
    const c = canvasOf(size), ctx = c.getContext('2d');
    const sw = source?.naturalWidth || source?.videoWidth || source?.width || 0;
    const sh = source?.naturalHeight || source?.videoHeight || source?.height || 0;
    if (sw > 0 && sh > 0) {
      const scale = Math.min(size / sw, size / sh);
      const dw = sw * scale, dh = sh * scale;
      ctx.drawImage(source, (size - dw) / 2, (size - dh) / 2, dw, dh);
    } else if (source) {
      ctx.drawImage(source, 0, 0, size, size);
    }
    const url = c.toDataURL('image/png');
    c.width = c.height = 0;
    return url;
  }
  /** 合并图层下全部材质/分件 UV 画布，避免首块透明导致缩略图或预览为空白，并匹配模型 UV 垂直方向。 */
  function composeEntriesPreview(entries, size = 128) {
    const c = canvasOf(size), ctx = c.getContext('2d');
    for (const entry of entries || []) {
      if (entry?.canvas && entry.canvas.width > 0 && entry.canvas.height > 0) {
        ctx.drawImage(entry.canvas, 0, 0, size, size);
      }
    }
    if (uvDown) flipCanvas(c);
    const url = c.toDataURL('image/png');
    c.width = c.height = 0;
    return url;
  }
  function addLayer(entries, channel, name, blend = false, { sourceImage = null, sourceUrl = null, normalRecipe = null, replaceId = null, recordHistory = true } = {}) {
    if (recordHistory) pushHistory();
    const thumb = sourceImage ? thumbnail(sourceImage, 128) : composeEntriesPreview(entries, 128);
    if (replaceId) {
      const idx = layers.findIndex(l => l.id === replaceId);
      if (idx >= 0) {
        const prev = layers[idx];
        const nextLayer = {
          ...prev,
          name: name || prev.name,
          entries,
          thumbnail: thumb,
          hasSource: !!(sourceUrl || prev.sourceUrl),
          sourceUrl: sourceUrl || prev.sourceUrl || null,
          normalRecipe: normalRecipe !== undefined ? normalRecipe : (prev.normalRecipe || null),
          maskEntries: prev.maskEntries || null,
          maskUndo: prev.maskUndo || null,
          maskZoneSelection: prev.maskZoneSelection || null,
        };
        layers = layers.map((l, i) => (i === idx ? nextLayer : l));
        recompose({ channels: [channel] });
        return nextLayer.id;
      }
    }
    const id = crypto.randomUUID();
    layers.push({ id, name, channel, visible: true, opacity: 1, blend, normalGain: 1, invertXY: false, normalRecipe: normalRecipe || null, thumbnail: thumb, hasSource: !!sourceUrl, sourceUrl: sourceUrl || null, entries });
    recompose({ channels: [channel] });
    return id;
  }
  async function setTexture(url, options = {}) {
    const image = await imageOf(url); pending = { image, url, name: options.name || '导入图片', channel: options.channel || 'color' }; selectedChannel = pending.channel;
    notify(`图片已就绪：${image.naturalWidth} × ${image.naturalHeight}，调整视角后点击投射。`);
    return { width: image.naturalWidth, height: image.naturalHeight };
  }
  function resolveFadeParam(fade, fallback = DEFAULT_SINGLE_FADE) {
    if (typeof fade === 'string' && GRAZING_GUARD_PRESETS[fade]) return GRAZING_GUARD_PRESETS[fade].fade;
    if (Array.isArray(fade) && fade.length >= 2) {
      const a = Number(fade[0]), b = Number(fade[1]);
      if (Number.isFinite(a) && Number.isFinite(b) && b > a) return [a, b];
    }
    return fallback;
  }
  async function project({ size = 4096, channel = selectedChannel, scale = 1, offsetX = 0, offsetY = 0, rotation = 0, flipY = false, normalSpace = 'tangent', projectionSnapshot = null, normalBlend = false, edgeFeather = 0, fade = DEFAULT_SINGLE_FADE, geoNormalGuard = true, replaceId = null, normalRecipe = null, recordHistory = true } = {}) {
    if (!pending) throw new Error('请先上传或生成一张 PNG 图片。');if(projectionSnapshot?.modelId&&projectionSnapshot.modelId!==model.uuid)throw new Error('生成图片对应的模型已更换，请重新生成当前视角。');
    if (busy) throw new Error('正在处理贴图，请稍候。');
    checkBakeSize(renderer, size); ensureMemory(size, 'bake');
    busy = true; freezeControls(); const previousMode = renderMode;
    try {
      await tick();
      // Use real materials to preserve material group indices in the UV baker.
      setRender('MAT');
      const resolvedFade = resolveFadeParam(fade, DEFAULT_SINGLE_FADE);
      const guardOn = geoNormalGuard !== false;
      const result = await bakeProjection({ renderer, meshes: bakeMeshes(projectionSnapshot), clipPlane: bakeClip(projectionSnapshot), camera: projectionSnapshot?.camera || camera, viewportAspect: projectionSnapshot?.aspect, image: pending.image, size, channel, scale, offsetX, offsetY, rotation, flipY, uvDown, normalSpace, fade: resolvedFade, geoNormalGuard: guardOn, edgeFeather: edgeFeather || projectionSnapshot?.edgeFeather || 0 });
      const entries = result.map(e => ({ key: `${e.mesh.uuid}:${e.materialIndex}`, canvas: e.canvas }));
      if (!entries.length) throw new Error('没有可投射的 UV 网格。');
      const recipeToSave = normalRecipe ? { ...normalRecipe, fade: normalRecipe.fade || resolvedFade } : null;
      const layerId = addLayer(entries, channel, `${channel === 'normal' ? '法线投射' : '颜色投射'} · ${pending.name}`, channel === 'normal' && normalBlend, { sourceImage: pending.image, sourceUrl: pending.url, normalRecipe: recipeToSave, replaceId, recordHistory });
      notify(`已烘焙 ${size} × ${size} ${channel === 'normal' ? '法线' : '颜色'}贴图，可旋转模型检查。`);
      return layerId;
    } catch (error) { throw explainGPUError(error, size); } finally { busy = false; releaseControls(); setRender(previousMode); }
  }
  /** 将外部图像按当前工作台 UV 约定（OpenGL / glTF）绘制为独立画布，供 UV 应用与 MetaHuman 修图共用。 */
  function drawImageToUvCanvas(image, size, { invertGreen = false } = {}) {
    checkBakeSize(renderer, size);
    ensureMemory(size, 'bake');
    const canvas = canvasOf(size);
    const ctx = canvas.getContext('2d');
    if (uvDown) { ctx.translate(0, size); ctx.scale(1, -1); }
    ctx.drawImage(image, 0, 0, size, size);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    if (invertGreen) {
      const data = ctx.getImageData(0, 0, size, size);
      for (let i = 1; i < data.data.length; i += 4) data.data[i] = 255 - data.data[i];
      ctx.putImageData(data, 0, 0);
    }
    return canvas;
  }
  async function applyUV({ channel = selectedChannel, size = 4096, flipY = false } = {}) {
    if (!pending) throw new Error('请先上传一张与模型 UV 对应的图片。');
    const canvas = drawImageToUvCanvas(pending.image, size, { invertGreen: channel === 'normal' && flipY });
    const entries = records.filter(r => r.uv).map(r => ({ key: r.key, canvas }));
    if (!entries.length) throw new Error('模型没有 UV，请先展开 UV。');
    addLayer(entries, channel, `${channel === 'normal' ? '法线 UV' : '颜色 UV'} · ${pending.name}`, false, { sourceImage: pending.image, sourceUrl: pending.url }); notify('已按现有 UV 替换贴图。');
  }
  /** 将 MetaHuman 修复后的颜色与 OpenGL 法线贴图作为可撤销图层同步写入主模型工作台，方便 B 键对照原图。 */
  async function applyMetaHumanRepairMaps({ baseColorUrl = null, normalGlUrl = null, label = 'MetaHuman 贴图修复' } = {}) {
    if (!baseColorUrl && !normalGlUrl) throw new Error('缺少可应用的修复贴图。');
    const mainId = assemblyParts.find(p => p.isMain)?.id || null;
    const matched = mainId ? records.filter(r => r.uv && r.mesh?.userData?.assemblyId === mainId) : [];
    const targetRecords = matched.length ? matched : records.filter(r => r.uv);
    if (!targetRecords.length) throw new Error('当前模型没有 UV，无法写入贴图图层。');
    const maxSize = gpuLimits(renderer).maxTextureSize || 4096;
    const [colorImg, normalImg] = await Promise.all([
      baseColorUrl ? imageOf(baseColorUrl) : Promise.resolve(null),
      normalGlUrl ? imageOf(normalGlUrl) : Promise.resolve(null),
    ]);
    let hasHistoryPushed = false;
    const appliedIds = [];
    const pushRepairLayer = (img, url, channel, suffix) => {
      if (!img) return;
      const size = Math.min(maxSize, Math.max(img.naturalWidth || 2048, img.naturalHeight || 2048));
      const canvas = drawImageToUvCanvas(img, size, { invertGreen: false });
      const entries = targetRecords.map(r => ({ key: r.key, canvas }));
      const layerName = `${label} · ${suffix}`;
      const existing = layers.findLast(l => l.channel === channel && l.name === layerName && l.visible);
      const id = addLayer(entries, channel, layerName, false, {
        sourceImage: img,
        sourceUrl: url,
        replaceId: existing?.id || null,
        recordHistory: !hasHistoryPushed,
      });
      hasHistoryPushed = true;
      appliedIds.push(id);
    };
    pushRepairLayer(colorImg, baseColorUrl, 'color', '颜色');
    pushRepairLayer(normalImg, normalGlUrl, 'normal', '法线');
    notify('已将修复后贴图写入工作台图层，可按 B 键对比原图或 Cmd+Z 撤销。');
    return { layerIds: appliedIds };
  }
  function resolveColorNormalParams(params, strengthFallback) {
    const basePreset = NORMAL_DETAIL_PRESETS[params?.preset] || NORMAL_DETAIL_PRESETS.sculpt;
    return {
      ...basePreset,
      ...(params || {}),
      strength: Number(params?.strength ?? strengthFallback ?? basePreset.strength) || basePreset.strength,
    };
  }
  async function buildColorUvNormalEntries(size, resolvedParams, fillNeutralPadding, flipY) {
    const entries = [];
    for (const record of records.filter(r => r.uv)) {
      const source = canvasOf(size);
      if (record.colorCanvas && layers.some(l => l.channel === 'color' && l.visible)) source.getContext('2d').drawImage(record.colorCanvas, 0, 0, size, size);
      else drawOriginal(record, 'color', source);
      const effectiveFlipY = Boolean(flipY) !== Boolean(uvDown);
      const canvas = colorCanvasToAlignedNormalCanvas(source, {
        size,
        workSize: Math.min(4096, size),
        fillNeutralPadding,
        ...resolvedParams,
        flipY: effectiveFlipY,
      });
      source.width = source.height = 0;
      entries.push({ key: record.key, canvas });
      await tick();
    }
    return entries;
  }
  async function generateNormal({ size = 4096, params = null, strength = 2.6, blend = true, flipY = false, replaceId = null, recordHistory = true } = {}) {
    if (!model) throw new Error('请先导入模型。');
    if (busy) throw new Error('请等当前操作完成。');
    checkBakeSize(renderer, size); ensureMemory(size, 'bake');
    busy = true;
    try {
      const resolved = resolveColorNormalParams(params, strength);
      const entries = await buildColorUvNormalEntries(size, resolved, !blend, flipY);
      if (!entries.length) throw new Error('当前模型没有可用 UV。');
      const presetLabel = NORMAL_DETAIL_PRESETS[resolved.preset]?.label || '色法对齐';
      const id = addLayer(entries, 'normal', `全模型对齐法线 · ${presetLabel}`, !!blend, {
        replaceId,
        recordHistory,
        normalRecipe: { kind: 'uv-color', size, flipY: !!flipY, params: resolved },
      });
      notify(`4K 全模型色法对齐法线（${presetLabel}）已${blend ? ' RNM 叠加到原法线' : '替换'}，可在「图层」实时微调深浅。`);
      return id;
    } finally { busy = false; }
  }
  /** 绕竖直 Y 轴旋转主模型（保持外层拼装坐标系始终与世界左右 X / 前后 Z 一致，避免校准朝向后镜像和位移错轴）。 */
  function rotateModelY(deg) {
    if (!model) throw new Error('请先导入模型。');
    assertUnlocked();
    const target = assemblyParts.find(p => p.isMain)?.root || group;
    target.rotation.y += THREE.MathUtils.degToRad(Number(deg) || 0);
    target.updateMatrixWorld(true);
    emit();
    return Math.round(THREE.MathUtils.radToDeg(target.rotation.y));
  }
  /** 将当前相机朝向设为模型的正面（+Z），并自动摆正到正视视角。 */
  function setCurrentAsFront() {
    if (!model) throw new Error('请先导入模型。');
    assertUnlocked();
    const dx = camera.position.x - controls.target.x;
    const dz = camera.position.z - controls.target.z;
    const yaw = Math.atan2(dx, dz);
    const target = assemblyParts.find(p => p.isMain)?.root || group;
    if (Number.isFinite(yaw)) {
      target.rotation.y -= yaw;
      target.updateMatrixWorld(true);
    }
    viewFrom('front');
    emit();
    return Math.round(THREE.MathUtils.radToDeg(target.rotation.y));
  }
  /** 从当前合成颜色贴图提取多尺度色法对齐法线，以 RNM 方式叠加在原法线之上。 */
  async function overlayMicroNormal({ size = 4096, params = null, strength = 2.2 } = {}) {
    if (!model) throw new Error('请先导入模型。');
    if (busy) throw new Error('请等当前操作完成。');
    checkBakeSize(renderer, size); ensureMemory(size, 'bake');
    busy = true;
    try {
      const resolved = resolveColorNormalParams(params, strength);
      const entries = await buildColorUvNormalEntries(size, resolved, false, false);
      if (!entries.length) throw new Error('当前模型没有可用 UV。');
      const id = addLayer(entries, 'normal', '颜色微表面法线', true, {
        normalRecipe: { kind: 'uv-color', size, flipY: false, params: resolved },
      });
      notify('已从当前颜色叠加色法对齐法线（保留原法线大结构）。');
      return id;
    } finally { busy = false; }
  }
  /** 串行原地重烘焙基于视角的法线图层（支持先 1024px 实时预览再 4096px 精烘，绝不修改待投射图片 pending）。 */
  async function reprojectNormalLayer(layerId, { imageUrl, size = 4096, params = null, recordHistory = false } = {}) {
    while (busy) await tick();
    if (!model) return null;
    const layer = layers.find(x => x.id === layerId);
    const recipe = layer?.normalRecipe;
    if (!layer || !recipe || (recipe.kind !== 'projected-color' && recipe.kind !== 'projected-height')) return null;
    const snap = recipe.snapshot || null;
    if (snap?.modelId && snap.modelId !== model.uuid) return null;

    const targetSize = Number(size) || recipe.size || 4096;
    checkBakeSize(renderer, targetSize); ensureMemory(targetSize, 'bake');
    busy = true; freezeControls(); const previousMode = renderMode;
    try {
      const nextUrl = imageUrl || layer.sourceUrl || recipe.sourceUrl;
      const img = await imageOf(nextUrl);
      setRender('MAT');
      const tr = recipe.transform || {};
      const result = await bakeProjection({
        renderer,
        meshes: bakeMeshes(snap),
        clipPlane: bakeClip(snap),
        camera: snap?.camera || camera,
        viewportAspect: snap?.aspect,
        image: img,
        size: targetSize,
        channel: 'normal',
        scale: tr.scale ?? 1,
        offsetX: tr.offsetX ?? 0,
        offsetY: tr.offsetY ?? 0,
        rotation: tr.rotation ?? 0,
        flipY: false,
        uvDown,
        normalSpace: 'tangent',
        fade: resolveFadeParam(recipe.fade, DEFAULT_SINGLE_FADE),
        geoNormalGuard: true,
        edgeFeather: snap?.edgeFeather || 0,
      });
      const entries = result.map(e => ({ key: `${e.mesh.uuid}:${e.materialIndex}`, canvas: e.canvas }));
      if (!entries.length) return null;
      const nextRecipe = { ...recipe, params: { ...(recipe.params || {}), ...(params || {}) } };
      addLayer(entries, 'normal', layer.name, layer.blend, {
        sourceImage: img,
        sourceUrl: nextUrl,
        normalRecipe: nextRecipe,
        replaceId: layer.id,
        recordHistory,
      });
      return layer.id;
    } finally {
      busy = false;
      releaseControls();
      setRender(previousMode);
    }
  }
  /** 串行原地重算全模型 UV 色法对齐法线图层（支持先 1024px 实时预览再 4096px 精烘）。 */
  async function rebuildUvNormalLayer(layerId, { size = 4096, params = null, recordHistory = false } = {}) {
    while (busy) await tick();
    if (!model) return null;
    const layer = layers.find(x => x.id === layerId);
    const recipe = layer?.normalRecipe;
    if (!layer || !recipe || recipe.kind !== 'uv-color') return null;

    const targetSize = Number(size) || recipe.size || 4096;
    checkBakeSize(renderer, targetSize); ensureMemory(targetSize, 'bake');
    busy = true;
    try {
      const resolved = resolveColorNormalParams({ ...(recipe.params || {}), ...(params || {}) });
      const entries = await buildColorUvNormalEntries(targetSize, resolved, !layer.blend, !!recipe.flipY);
      if (!entries.length) return null;
      const nextRecipe = { ...recipe, params: resolved };
      const presetLabel = NORMAL_DETAIL_PRESETS[resolved.preset]?.label || '色法对齐';
      const nextName = layer.name.startsWith('全模型对齐法线') ? `全模型对齐法线 · ${presetLabel}` : layer.name;
      addLayer(entries, 'normal', nextName, layer.blend, {
        normalRecipe: nextRecipe,
        replaceId: layer.id,
        recordHistory,
      });
      return layer.id;
    } finally {
      busy = false;
    }
  }
  function getLayers() {
    return layers.map(({ entries, maskEntries, maskUndo, sourceUrl, normalRecipe, ...layer }) => ({
      ...layer,
      normalGain: layer.normalGain ?? 1,
      invertXY: !!layer.invertXY,
      hasMask: !!maskEntries?.length,
      maskZoneSelection: Array.isArray(layer.maskZoneSelection) ? [...layer.maskZoneSelection] : null,
      maskUndoCount: maskUndo?.length || 0,
      normalRecipe: normalRecipe ? { kind: normalRecipe.kind, size: normalRecipe.size || 4096, params: { ...(normalRecipe.params || {}) } } : null,
    }));
  }
  /** 生成指定图层的完整预览（投射源图与全部材质 UV 映射合成图）。 */
  function getLayerPreview(id, { size = 1024 } = {}) {
    const layer = layers.find(x => x.id === id);
    if (!layer) return null;
    return {
      id: layer.id,
      name: layer.name,
      channel: layer.channel,
      hasSource: !!layer.sourceUrl,
      sourceUrl: layer.sourceUrl || null,
      uvUrl: composeEntriesPreview(layer.entries, size),
    };
  }
  function setLayer(id, changes, { recordHistory = true } = {}) {
    const idx = layers.findIndex(x => x.id === id);
    if (idx < 0) return;
    if (recordHistory) pushHistory();
    const targetChannel = layers[idx].channel;
    layers = layers.map((x, i) => (i === idx ? { ...x, ...changes } : x));
    recompose({ channels: [targetChannel] });
  }
  function deleteLayer(id) { const target = layers.find(l => l.id === id); pushHistory(); layers = layers.filter(l => l.id !== id); recompose({ channels: target ? [target.channel] : ['color', 'normal', 'emissive'] }); }
  function undo() { if (!history.length) return; redoStack.push(layers.map(l => ({ ...l }))); layers = history.pop(); recompose(); }
  function redo() { if (!redoStack.length) return; history.push(layers.map(l => ({ ...l }))); layers = redoStack.pop(); recompose(); }
  function setProjection(mode) {
    assertUnlocked();
    const next = mode === 'Orthographic' ? orthographic : perspective;
    if (next === camera) return;
    const tanHalfFov = Math.tan(THREE.MathUtils.degToRad(perspective.fov * 0.5));
    if (next === orthographic) {
      const dist = Math.max(0.1, perspective.position.distanceTo(controls.target));
      const halfH = Math.max(0.12, dist * tanHalfFov);
      orthographic.top = halfH;
      orthographic.bottom = -halfH;
      orthographic.zoom = 1;
      next.position.copy(perspective.position);
      next.quaternion.copy(perspective.quaternion);
    } else {
      const halfH = Math.max(0.12, (orthographic.top || 1.2) / (orthographic.zoom || 1));
      const dist = halfH / Math.max(1e-4, tanHalfFov);
      const dir = new THREE.Vector3().subVectors(orthographic.position, controls.target);
      if (dir.lengthSq() < 1e-8) dir.set(0, 0, 1).applyQuaternion(orthographic.quaternion);
      dir.normalize();
      perspective.position.copy(controls.target).addScaledVector(dir, dist);
      perspective.quaternion.copy(orthographic.quaternion);
    }
    camera = next;
    controls.object = camera; resize(); controls.update();
  }
  /** 由任意拍摄相机解算当前视角相对模型正面 (+Z) 的偏航/俯仰姿态。 */
  function computeCameraPose(targetCamera) {
    if (!targetCamera?.quaternion) return computeCameraPoseFromDirection([0, 0, 1], { isOrthographic: false });
    const viewDir = new THREE.Vector3(0, 0, 1).applyQuaternion(targetCamera.quaternion).normalize();
    return computeCameraPoseFromDirection(viewDir, { isOrthographic: !!targetCamera.isOrthographicCamera });
  }
  /** 采集可见网格在目标相机空间下的抽样点云（支持剖面过滤），用于计算紧裁切视锥与线性深度范围。 */
  function sampleVisibleCamSpacePoints(cam) {
    const visibleMeshes = meshes.filter(m => m.visible && m.geometry?.attributes?.position);
    if (!visibleMeshes.length) return [];
    cam.updateMatrixWorld(true);
    let totalVerts = 0;
    for (const m of visibleMeshes) totalVerts += m.geometry.attributes.position.count;
    const step = Math.max(1, Math.floor(totalVerts / 10000));
    const points = [];
    const worldPt = new THREE.Vector3();
    const camPt = new THREE.Vector3();
    const clipPlane = activePlane;
    for (const m of visibleMeshes) {
      m.updateWorldMatrix(true, false);
      const pos = m.geometry.attributes.position;
      for (let i = 0; i < pos.count; i += step) {
        worldPt.fromBufferAttribute(pos, i).applyMatrix4(m.matrixWorld);
        if (clipPlane && clipPlane.distanceToPoint(worldPt) < -1e-4) continue;
        camPt.copy(worldPt).applyMatrix4(cam.matrixWorldInverse);
        points.push([camPt.x, camPt.y, camPt.z]);
      }
      if (!m.geometry.boundingBox) m.geometry.computeBoundingBox();
      const box = m.geometry.boundingBox;
      if (box && !clipPlane) {
        for (let b = 0; b < 8; b++) {
          worldPt.set(b & 1 ? box.max.x : box.min.x, b & 2 ? box.max.y : box.min.y, b & 4 ? box.max.z : box.min.z).applyMatrix4(m.matrixWorld);
          camPt.copy(worldPt).applyMatrix4(cam.matrixWorldInverse);
          points.push([camPt.x, camPt.y, camPt.z]);
        }
      }
    }
    return points;
  }
  function computeGeoDepthRange(cam) {
    const pts = sampleVisibleCamSpacePoints(cam);
    if (!pts.length) return { near: 0.1, far: 10 };
    const f = computeTightOrthoFrustum(pts, { padding: 1.06 });
    return { near: f.depthNear, far: f.depthFar };
  }
  /** 保持当前相机观察方向，构建偏心紧裁切 1:1 正交相机与精确深度范围，彻底消除透视畸变与废边距。 */
  function buildTightOrthoCamera(baseCamera) {
    const orthoCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.01, 100);
    orthoCam.position.copy(baseCamera.position);
    orthoCam.quaternion.copy(baseCamera.quaternion);
    orthoCam.up.copy(baseCamera.up);
    orthoCam.zoom = 1;
    orthoCam.updateMatrixWorld(true);
    const pts = sampleVisibleCamSpacePoints(orthoCam);
    if (!pts.length) {
      const { radius } = modelBounds();
      const half = Math.max(0.1, radius * 1.06);
      Object.assign(orthoCam, { left: -half, right: half, top: half, bottom: -half, near: 0.01, far: Math.max(100, radius * 8) });
      orthoCam.updateProjectionMatrix();
      return { camera: orthoCam, depthRange: { near: 0.1, far: Math.max(1, radius * 4) } };
    }
    const f = computeTightOrthoFrustum(pts, { padding: 1.06 });
    Object.assign(orthoCam, { left: f.left, right: f.right, top: f.top, bottom: f.bottom, near: f.near, far: f.far });
    orthoCam.updateProjectionMatrix();
    orthoCam.updateMatrixWorld(true);
    return { camera: orthoCam, depthRange: { near: f.depthNear, far: f.depthFar } };
  }
  // Renders a 1536² square view with grid/shadow hidden; generation images and projectors share this frame.
  function renderSnapshot(targetCamera, { guideShading = false, stripTexture = false, includeGeoGuides = false, tightOrtho = false, depthRange = null } = {}) {
    const savedSize=renderer.getSize(new THREE.Vector2()), ratio=renderer.getPixelRatio(), mode=renderMode;
    const visibleGrid=grid.visible,visibleShadow=shadow.visible;grid.visible=false;shadow.visible=false;
    const background=scene.background;scene.background=new THREE.Color(0x777777);
    // Disable tonemapping and IBL. Color snapshots can optionally enable ultra-soft neutral clay shading
    // ('GUIDE' / 'GUIDE_CLAY') so smooth facial/organic volumes keep unmistakable 3D orientation without specular/dark shadows.
    const savedTone=renderer.toneMapping, savedEnv=scene.environment, savedEnvInt=scene.environmentIntensity, savedCompare=compareOriginal, savedWire=wireOverlayGroup.visible;
    const savedHemi=hemi.visible, savedKey=key.visible, savedFill=fill.visible;
    renderer.toneMapping=THREE.NoToneMapping; scene.environment=null; scene.environmentIntensity=0; compareOriginal=false; wireOverlayGroup.visible=false;
    let guideAmbient=null, guideKey=null, guideFill=null;
    const useClay = Boolean(guideShading && stripTexture);
    try {
      renderer.setPixelRatio(1);renderer.setSize(1536,1536,false);
      if (guideShading) {
        const hasAnyColorMap = !useClay && meshes.some(m => m.visible && records.some(r => r.mesh === m && Boolean(r.material?.map)));
        // 采用柔和侧上方雕塑主光 + 轻柔对侧补光，在无镜面高光与无死黑的前提下清晰显现眼窝、鼻底、唇缝、耳廓结构
        const ambIntensity = (hasAnyColorMap ? 0.56 : 0.42) * Math.PI;
        const keyIntensity = (hasAnyColorMap ? 0.46 : 0.62) * Math.PI;
        const fillIntensity = (hasAnyColorMap ? 0.10 : 0.14) * Math.PI;
        const { center } = modelBounds();
        const viewDir = new THREE.Vector3(0, 0, 1).applyQuaternion(targetCamera.quaternion).normalize();
        const camUp = new THREE.Vector3(0, 1, 0).applyQuaternion(targetCamera.quaternion).normalize();
        const camRight = new THREE.Vector3(1, 0, 0).applyQuaternion(targetCamera.quaternion).normalize();
        const keyDir = viewDir.clone().multiplyScalar(0.72).addScaledVector(camUp, 0.56).addScaledVector(camRight, 0.36).normalize();
        const fillDir = viewDir.clone().multiplyScalar(0.55).addScaledVector(camRight, -0.75).addScaledVector(camUp, 0.20).normalize();
        hemi.visible=false; key.visible=false; fill.visible=false;
        guideAmbient = new THREE.AmbientLight(0xffffff, ambIntensity);
        guideKey = new THREE.DirectionalLight(0xffffff, keyIntensity);
        guideKey.position.copy(center).addScaledVector(keyDir, 5);
        guideKey.target.position.copy(center);
        guideFill = new THREE.DirectionalLight(0xffffff, fillIntensity);
        guideFill.position.copy(center).addScaledVector(fillDir, 5);
        guideFill.target.position.copy(center);
        scene.add(guideAmbient, guideKey, guideKey.target, guideFill, guideFill.target);
        guideKey.target.updateMatrixWorld();
        guideFill.target.updateMatrixWorld();
        setRender(useClay ? 'GUIDE_CLAY' : 'GUIDE');
      } else {
        setRender('FLA');
      }
      renderer.render(scene,targetCamera);
      const image=renderer.domElement.toDataURL('image/png');
      // Same frame on a transparent background: keep GUIDE shading (when enabled) so Web Relay transparent viewport
      // PNGs also retain subtle 3D facial contours while preserving exact silhouette alpha for matting/alignment.
      scene.background=null;const clearAlpha=renderer.getClearAlpha();renderer.setClearAlpha(0);renderer.render(scene,targetCamera);
      const mask=renderer.domElement.toDataURL('image/png');
      let depthMap=null, normalMap=null;
      if (includeGeoGuides) {
        geoDepthRange = depthRange || computeGeoDepthRange(targetCamera);
        renderer.setClearAlpha(1);
        scene.background = new THREE.Color(0x000000);
        setRender('GEO_DEPTH');
        renderer.render(scene, targetCamera);
        depthMap = renderer.domElement.toDataURL('image/png');
        scene.background = new THREE.Color(0x8080ff);
        setRender('GEO_NORMAL');
        renderer.render(scene, targetCamera);
        normalMap = renderer.domElement.toDataURL('image/png');
      }
      renderer.setClearAlpha(clearAlpha);
      return {image,mask,depthMap,normalMap,tightOrtho:Boolean(tightOrtho),camera:targetCamera,aspect:1,modelId:model.uuid,size:1536,clip:activePlane?.clone()??null,hidden:meshes.filter(m=>!m.visible).map(m=>m.uuid),cameraPose:computeCameraPose(targetCamera),guideShading:Boolean(guideShading),stripTexture:useClay};
    } finally {
      if (guideAmbient) {
        scene.remove(guideAmbient, guideKey, guideKey.target, guideFill, guideFill.target);
        guideAmbient.dispose();
        guideKey?.dispose();
        guideFill?.dispose();
      }
      hemi.visible=savedHemi; key.visible=savedKey; fill.visible=savedFill;
      compareOriginal=savedCompare;
      wireOverlayGroup.visible=savedWire;
      renderer.toneMapping=savedTone; scene.environment=savedEnv; scene.environmentIntensity=savedEnvInt;
      renderer.setPixelRatio(ratio);renderer.setSize(savedSize.x,savedSize.y,false);scene.background=background;grid.visible=visibleGrid;shadow.visible=visibleShadow;
      setRender(mode);
      renderer.render(scene,viewLock?framedCamera(viewLock.camera):camera);
    }
  }
  function captureForGeneration(options = {}) {
    if (!model) throw new Error('请先导入模型。');
    // Stop inertia first: the snapshot and the locked preview must be the pose the user released on.
    freezeControls(); controls.update();
    let targetCamera;
    let depthRange = null;
    if (options.tightOrtho) {
      const built = buildTightOrthoCamera(camera);
      targetCamera = built.camera;
      depthRange = built.depthRange;
    } else {
      targetCamera = camera.clone();
      if (targetCamera.isPerspectiveCamera) targetCamera.aspect = 1;
      else { const height = (targetCamera.top - targetCamera.bottom) / 2; targetCamera.left = -height; targetCamera.right = height; }
      targetCamera.updateProjectionMatrix();
      targetCamera.updateMatrixWorld();
      if (options.includeGeoGuides) depthRange = computeGeoDepthRange(targetCamera);
    }
    try { return renderSnapshot(targetCamera, { ...options, depthRange }); } finally { releaseControls(); }
  }
  // 六个正轴视角 + 四个水平斜 45° 补投视角（防陡坡掠射角拉丝），默认仍以六正轴保证兼容与省额。
  const DEFAULT_SIX_FACES = ['front', 'back', 'left', 'right', 'top', 'bottom'];
  const FACES = {
    front: { dir: [0, 0, 1], up: [0, 1, 0] }, back: { dir: [0, 0, -1], up: [0, 1, 0] },
    left: { dir: [-1, 0, 0], up: [0, 1, 0] }, right: { dir: [1, 0, 0], up: [0, 1, 0] },
    top: { dir: [0, 1, 0], up: [0, 0, -1] }, bottom: { dir: [0, -1, 0], up: [0, 0, 1] },
    front_left: { dir: [-Math.SQRT1_2, 0, Math.SQRT1_2], up: [0, 1, 0] },
    front_right: { dir: [Math.SQRT1_2, 0, Math.SQRT1_2], up: [0, 1, 0] },
    back_left: { dir: [-Math.SQRT1_2, 0, -Math.SQRT1_2], up: [0, 1, 0] },
    back_right: { dir: [Math.SQRT1_2, 0, -Math.SQRT1_2], up: [0, 1, 0] },
  };
  /** 计算当前可见部件的紧密包围盒（单独编辑某一分件时自动满帧取景，提升 4K 像素利用率）。 */
  function modelBounds() {
    const box = new THREE.Box3();
    const visibleMeshes = meshes.filter(m => m.visible);
    if (visibleMeshes.length) {
      for (const m of visibleMeshes) box.expandByObject(m);
    } else {
      box.setFromObject(group);
    }
    return { box, center: box.getCenter(new THREE.Vector3()), radius: box.getSize(new THREE.Vector3()).length() / 2 };
  }
  function faceCamera(face) {
    const spec = FACES[face]; if (!spec) throw new Error(`未知视角：${face}`);
    const { box, center, radius } = modelBounds();
    const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, radius * .5, radius * 5.5);
    cam.up.set(...spec.up); cam.position.copy(center).addScaledVector(new THREE.Vector3(...spec.dir), radius * 3); cam.lookAt(center); cam.updateMatrixWorld();
    // Tight square framing from the bounding-box corners in camera space.
    let half = 0; const p = new THREE.Vector3();
    for (let i = 0; i < 8; i++) { p.set(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z).applyMatrix4(cam.matrixWorldInverse); half = Math.max(half, Math.abs(p.x), Math.abs(p.y)); }
    half *= 1.06; Object.assign(cam, { left: -half, right: half, top: half, bottom: -half }); cam.updateProjectionMatrix();
    return cam;
  }
  function captureFaces(faces = DEFAULT_SIX_FACES, options = {}) {
    if (!model) throw new Error('请先导入模型。');
    return faces.map(face => ({ face, ...renderSnapshot(faceCamera(face), options) }));
  }
  // Moves the live camera to look from one of the six axes, for inspecting that side.
  function viewFrom(face) {
    assertUnlocked(); const spec = FACES[face]; if (!spec) return;
    const { center } = modelBounds(), distance = camera.position.distanceTo(controls.target);
    // Orbit controls degenerate looking straight up/down; nudge towards the front.
    const dir = new THREE.Vector3(...spec.dir).add(new THREE.Vector3(0, 0, spec.dir[1] ? .02 : 0)).normalize();
    controls.target.copy(center); camera.position.copy(center).addScaledVector(dir, distance); camera.lookAt(center); controls.update();
  }
  function existingCoverage(key, channel, size, excludeId) {
    const relevant = layers.filter(l => l.id !== excludeId && l.channel === channel && l.visible && l.entries.some(e => e.key === key));
    if (!relevant.length) return null;
    const c = canvasOf(size), ctx = c.getContext('2d');
    for (const l of relevant) { ctx.globalAlpha = l.opacity; ctx.drawImage(l.entries.find(e => e.key === key).canvas, 0, 0, size, size); }
    const alpha = ctx.getImageData(0, 0, size, size).data; c.width = c.height = 0; return alpha;
  }
  // Bakes several view images into one layer. Each texel takes a facing-weighted average, so overlaps blend instead of seaming.
  async function projectViews({ views = [], size = 4096, channel = 'color', normalSpace = 'view', replaceId = null, name = '多视角投射', fillOnly = false, normalBlend = false, fade = null, geoNormalGuard = true } = {}) {
    const usable = views.filter(v => v?.image && v.snapshot?.camera);
    if (!usable.length) throw new Error('没有可投射的视角图片。');
    if (usable.some(v => v.snapshot.modelId !== model.uuid)) throw new Error('这些视角图片属于之前的模型，请重新生成。');
    if (busy) throw new Error('正在处理贴图，请稍候。');
    checkBakeSize(renderer, size); ensureMemory(size, 'bake');
    const hasDiag = usable.some(v => /_(left|right)$/i.test(String(v.snapshot?.face || v.face || '')) && /^(front|back)_/i.test(String(v.snapshot?.face || v.face || '')));
    const resolvedFade = fade ? resolveFadeParam(fade, DEFAULT_MULTI_FADE) : (hasDiag || usable.length >= 7 ? DEFAULT_DIAGONAL_MULTI_FADE : DEFAULT_MULTI_FADE);
    const guardOn = geoNormalGuard !== false;
    busy = true; const previousMode = renderMode, acc = new Map();
    try {
      setRender('MAT');
      for (const view of usable) {
        const image = await imageOf(view.image);
        const result = await bakeProjection({ renderer, meshes: bakeMeshes(view.snapshot), clipPlane: bakeClip(view.snapshot), camera: view.snapshot.camera, viewportAspect: 1, image, size, channel, uvDown, normalSpace: view.normalSpace || normalSpace, fade: resolvedFade, geoNormalGuard: guardOn, raw: true });
        for (const e of result) {
          const key = `${e.mesh.uuid}:${e.materialIndex}`;
          let a = acc.get(key); if (!a) acc.set(key, a = { color: new Uint8ClampedArray(size * size * 4), weight: new Float32Array(size * size) });
          if (channel === 'color') alignViewColors(a, e.data.data);
          (channel === 'emissive' ? accumulateMax : accumulateView)(a, e.data.data);
        }
      }
      const entries = [...acc].map(([key, a]) => {
        const canvas = canvasOf(size), ctx = canvas.getContext('2d');
        if (!ctx) throw new Error(`浏览器无法创建 ${size}×${size} 画布（内存不足），请改用较低尺寸。`);
        const pixels = finishAccumulator(a, { normal: channel === 'normal', full: 0.42 });
        // Fill-only: keep what earlier layers already painted, and only add where they left gaps.
        if (fillOnly) { const covered = existingCoverage(key, channel, size, replaceId); if (covered) for (let p = 3; p < pixels.length; p += 4) pixels[p] = pixels[p] * (255 - covered[p]) / 255; }
        ctx.putImageData(new ImageData(pixels, size, size), 0, 0);
        return { key, canvas };
      });
      if (!entries.length) throw new Error('没有可投射的 UV 网格。');
      pushHistory(); if (replaceId) layers = layers.filter(l => l.id !== replaceId);
      const id = crypto.randomUUID();
      layers.push({ id, name: `${name} · ${usable.length} 面`, channel, visible: true, opacity: 1, blend: channel === 'normal' && normalBlend, thumbnail: composeEntriesPreview(entries, 128), hasSource: false, sourceUrl: null, entries });
      recompose({ channels: [channel] });
      notify(`已把 ${usable.length} 个视角合并烘焙到 ${size} × ${size} ${channel === 'normal' ? '法线' : '颜色'}贴图。`);
      return id;
    } catch (error) { throw explainGPUError(error, size); } finally { busy = false; setRender(previousMode); }
  }
  /** 读取图层 UV 局部蒙版画布像素（返回 RGBA 数据，仅读取 Alpha 通道控制混合强度）。 */
  function readMaskPixels(maskCanvas, size) {
    if (!maskCanvas) return null;
    const mc = canvasOf(size), mx = mc.getContext('2d');
    mx.imageSmoothingEnabled = true;
    mx.imageSmoothingQuality = 'high';
    mx.drawImage(maskCanvas, 0, 0, size, size);
    const data = mx.getImageData(0, 0, size, size).data;
    mc.width = mc.height = 0;
    return data;
  }
  /** 按图层深度倍率、凹凸反转与局部蒙版即时调整切线空间法线并覆盖合成（供非 RNM 法线层使用）。 */
  function drawAdjustedNormal(ctx, detailCanvas, size, opacity, { gain = 1, invertXY = false, maskCanvas = null } = {}) {
    const scaleXY = (invertXY ? -1 : 1) * Math.max(0.05, Number(gain) || 1);
    const maskData = readMaskPixels(maskCanvas, size);
    const base = ctx.getImageData(0, 0, size, size), d = canvasOf(size), dx = d.getContext('2d');
    dx.drawImage(detailCanvas, 0, 0, size, size);
    const det = dx.getImageData(0, 0, size, size).data, b = base.data; d.width = d.height = 0;
    for (let p = 0; p < b.length; p += 4) {
      const ma = maskData ? maskData[p + 3] / 255 : 1;
      const a = (det[p + 3] / 255) * ma * opacity; if (!a) continue;
      let nx = (det[p] / 127.5 - 1) * scaleXY;
      let ny = (det[p + 1] / 127.5 - 1) * scaleXY;
      let nz = Math.max(1e-3, det[p + 2] / 127.5 - 1);
      const l = Math.hypot(nx, ny, nz) || 1;
      nx /= l; ny /= l; nz /= l;
      b[p] += ((nx + 1) * 127.5 - b[p]) * a;
      b[p + 1] += ((ny + 1) * 127.5 - b[p + 1]) * a;
      b[p + 2] += ((nz + 1) * 127.5 - b[p + 2]) * a;
    }
    ctx.putImageData(base, 0, 0);
  }
  // Reoriented normal mapping (RNM): detail normals bend the base normal instead of replacing it.
  function blendDetailNormal(ctx, detailCanvas, size, opacity, { gain = 1, invertXY = false, maskCanvas = null } = {}) {
    const scaleXY = (invertXY ? -1 : 1) * Math.max(0.05, Number(gain) || 1);
    const adjust = scaleXY !== 1;
    const maskData = readMaskPixels(maskCanvas, size);
    const base = ctx.getImageData(0, 0, size, size), d = canvasOf(size), dx = d.getContext('2d');
    dx.drawImage(detailCanvas, 0, 0, size, size);
    const det = dx.getImageData(0, 0, size, size).data, b = base.data; d.width = d.height = 0;
    for (let p = 0; p < b.length; p += 4) {
      const ma = maskData ? maskData[p + 3] / 255 : 1;
      const a = (det[p + 3] / 255) * ma * opacity; if (!a) continue;
      const tx = b[p] / 127.5 - 1, ty = b[p + 1] / 127.5 - 1, tz = Math.max(0.1, b[p + 2] / 127.5);          // base + (0,0,1)
      let ux, uy, uz;
      if (adjust) {
        let nx = (det[p] / 127.5 - 1) * scaleXY;
        let ny = (det[p + 1] / 127.5 - 1) * scaleXY;
        let nz = Math.max(1e-3, det[p + 2] / 127.5 - 1);
        const nl = Math.hypot(nx, ny, nz) || 1;
        ux = -(nx / nl); uy = -(ny / nl); uz = nz / nl;
      } else {
        ux = -(det[p] / 127.5 - 1); uy = -(det[p + 1] / 127.5 - 1); uz = Math.max(1e-3, det[p + 2] / 127.5 - 1);
      }
      const k = (tx * ux + ty * uy + tz * uz) / tz;
      let rx = tx * k - ux, ry = ty * k - uy, rz = Math.max(0.08, tz * k - uz); const l = Math.hypot(rx, ry, rz) || 1; rx /= l; ry /= l; rz /= l;
      b[p] += ((rx + 1) * 127.5 - b[p]) * a; b[p + 1] += ((ry + 1) * 127.5 - b[p + 1]) * a; b[p + 2] += ((rz + 1) * 127.5 - b[p + 2]) * a;
    }
    ctx.putImageData(base, 0, 0);
  }
  const canvasTexture = (canvas, srgb) => { const t = new THREE.CanvasTexture(canvas); t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace; t.flipY = true; t.anisotropy = Math.min(renderer.capabilities.getMaxAnisotropy(), 8); return t; };
  // Generation output (e.g. Tripo 4K/8K maps on the original UVs) re-baked onto the current UV layout.
  async function transferHires(file, { size = 4096 } = {}) {
    if (!model) throw new Error('请先导入模型。');
    if (busy) throw new Error('正在处理贴图，请稍候。');
    checkBakeSize(renderer, size); ensureMemory(size, 'bake');
    const url = URL.createObjectURL(file); busy = true;
    try {
      const src = (await new GLTFLoader().loadAsync(url)).scene, srcMeshes = []; src.traverse(m => { if (m.isMesh) srcMeshes.push(m); });
      const targets = meshes.filter(m => m.geometry.attributes.uv);
      if (srcMeshes.length !== targets.length) throw new Error(`原件有 ${srcMeshes.length} 个网格，当前模型有 ${targets.length} 个，无法对应。`);
      const report = [];
      for (let i = 0; i < targets.length; i++) {
        const sm = srcMeshes[i], sMat = Array.isArray(sm.material) ? sm.material[0] : sm.material, record = records.find(r => r.mesh === targets[i]);
        const maps = [['color', sMat.map], ['normal', sMat.normalMap], ['orm', sMat.roughnessMap || sMat.metalnessMap]].filter(([, t]) => t?.image).map(([name, texture]) => ({ name, texture, normal: name === 'normal' }));
        if (!maps.length) throw new Error('原件里没有可转移的贴图。');
        const sizes = Object.fromEntries(maps.map(m => [m.name, `${m.texture.image.width}×${m.texture.image.height}`]));
        const { canvases, matched, total } = await transferBake({ renderer, target: targets[i].geometry, source: sm.geometry, maps, size });
        const o = record.original;
        if (canvases.color) { o.map?.dispose?.(); o.map = canvasTexture(canvases.color, true); o.color.set(0xffffff); }
        if (canvases.normal) { o.normalMap = canvasTexture(canvases.normal, false); o.normalScale.set(1, 1); }
        if (canvases.orm) { record.ormBase = canvases.orm; o.roughness = 1; o.metalness = 1; }
        report.push({ matched, total, sizes });
      }
      src.traverse(m => { if (m.isMesh) { m.geometry.dispose(); [].concat(m.material).forEach(x => { ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap'].forEach(k => x[k]?.dispose()); x.dispose(); }); } });
      recompose({ forceORM: true });
      const r = report[0];
      notify(`已把原件贴图（${Object.entries(r.sizes).map(([k, v]) => `${{ color: '颜色', normal: '法线', orm: 'ORM' }[k]} ${v}`).join('、')}）转烘焙到当前 UV，输出 ${size}×${size}；三角形对应 ${r.matched}/${r.total}。`);
      return report;
    } finally { busy = false; URL.revokeObjectURL(url); }
  }
  // Soft edges everywhere: vertices that share a position (UV seams, split hard edges) get one
  // averaged normal. Normals of already-soft vertices are kept, because the generator's normal
  // map was baked against them; recomputing from faces would shift that bake.
  function smoothNormals() {
    assertUnlocked(); let seamVerts = 0, hardSeams = 0, maxTurn = 0;
    for (const mesh of meshes) {
      const g = mesh.geometry, pos = g.attributes.position;
      if (!g.attributes.normal) { g.computeVertexNormals(); }
      const box = new THREE.Box3().setFromBufferAttribute(pos), q = 2e4 / Math.max(1e-6, box.getSize(new THREE.Vector3()).length());
      const groups = new Map();
      for (let i = 0; i < pos.count; i++) { const k = `${Math.round(pos.getX(i) * q)},${Math.round(pos.getY(i) * q)},${Math.round(pos.getZ(i) * q)}`; const list = groups.get(k); list ? list.push(i) : groups.set(k, [i]); }
      const n = g.attributes.normal, v = new THREE.Vector3(), w = new THREE.Vector3();
      for (const list of groups.values()) {
        if (list.length < 2) continue;
        v.set(0, 0, 0); for (const i of list) v.add(w.fromBufferAttribute(n, i)); v.normalize();
        let split = false;
        for (const i of list) { const turn = Math.acos(Math.min(1, w.fromBufferAttribute(n, i).dot(v))) * 180 / Math.PI; if (turn > 1) split = true; maxTurn = Math.max(maxTurn, turn); n.setXYZ(i, v.x, v.y, v.z); }
        seamVerts += list.length; if (split) hardSeams++;
      }
      n.needsUpdate = true; if (g.attributes.uv && g.index) g.computeTangents();
    }
    emit();
    notify(hardSeams ? `已软化 ${hardSeams} 处硬边（接缝顶点 ${seamVerts} 个），法线最大改变 ${maxTurn.toFixed(1)}°。` : `检查了 ${seamVerts} 个接缝顶点：原本已全部是软边，未作改动。`);
    return { hardSeams, seamVerts, maxTurnDeg: maxTurn };
  }
  // Shape shading: cavity darkening + ridge highlight computed from mesh curvature, normal-map detail and AO.
  async function bakeShapeShade({ size = 4096 } = {}) {
    if (busy) throw new Error('正在处理贴图，请稍候。');
    const usable = records.filter(r => r.uv); if (!usable.length) throw new Error('模型没有 UV。');
    checkBakeSize(renderer, size); ensureMemory(size, 'bake'); busy = true;
    try {
      const t = performance.now();
      if (!usable.some(r => r.aoCanvas)) { const maps = await bakeAO({ renderer, meshes: meshes.filter(m => m.visible), size, samples: 96 }); for (const r of records) if (maps.has(r.key)) r.aoCanvas = maps.get(r.key); }
      for (const r of usable) {
        const { curvature } = bakeVertexCurvature({ renderer, mesh: r.mesh, materialIndex: r.index, size });
        // Measured: normal-map divergence is per-texel noise on generator bakes (correlation 0.003 with the
        // mesh), so only the mesh curvature and AO drive shading — both follow the real carved forms.
        let ao = null; if (r.aoCanvas) { const a = canvasOf(size); a.getContext('2d').drawImage(r.aoCanvas, 0, 0, size, size); const d = a.getContext('2d').getImageData(0, 0, size, size).data; ao = new Uint8Array(size * size); for (let i = 0; i < ao.length; i++) ao[i] = d[i * 4]; a.width = a.height = 0; }
        r.shadeData = { size, curvature, ao };
        r.shadeCanvas = buildShadeCanvas({ size, curvature, ao, cavity: shadeOptions.cavity, edge: shadeOptions.edge });
      }
      shadeOptions.on = true; recompose({ channels: ['color'], forceORM: true });
      notify(`已按模型形状加明暗（${size}×${size}）：凹处压暗、凸棱提亮，用时 ${((performance.now() - t) / 1000).toFixed(1)} 秒。`);
      return { ms: performance.now() - t };
    } catch (error) { throw explainGPUError(error, size); } finally { busy = false; }
  }
  // UV refinement: hand the current atlas to the image model, keep only its fine detail.
  function getUvSources({ channel = 'color', size = 2048 } = {}) {
    const usable = records.filter(r => r.uv && r.mesh.visible && !r.mesh.userData.paintLocked);
    if (!usable.length) throw new Error('没有可细化的未锁定可见部件。');
    return usable.map(r => { const c = canvasOf(size);
      if (channel === 'color') { c.getContext('2d').drawImage(colorSource(r, size), 0, 0); }
      else { drawOriginal(r, 'normal', c); if (r.normalCanvas && layers.some(l => l.channel === 'normal' && l.visible)) c.getContext('2d').drawImage(r.normalCanvas, 0, 0, size, size); }
      return { key: r.key, image: c.toDataURL('image/png') }; });
  }
  async function applyUvRefine({ results, channel = 'color', size = 4096, strength = 1 }) {
    if (busy) throw new Error('正在处理贴图，请稍候。');
    checkBakeSize(renderer, size); ensureMemory(size, 'bake'); busy = true;
    try {
      const entries = []; let kept = 0, skipped = 0;
      for (const { key, image } of results) {
        const r = records.find(x => x.key === key); if (!r) continue;
        const cur = canvasOf(size); if (channel === 'color') cur.getContext('2d').drawImage(colorSource(r, size), 0, 0); else { drawOriginal(r, 'normal', cur); if (r.normalCanvas) cur.getContext('2d').drawImage(r.normalCanvas, 0, 0, size, size); }
        const ai = canvasOf(size); ai.getContext('2d').drawImage(await imageOf(image), 0, 0, size, size);
        const cov = uvMask(r, size).getContext('2d').getImageData(0, 0, size, size).data, coverage = new Uint8Array(size * size);
        for (let i = 0; i < coverage.length; i++) coverage[i] = cov[i * 4 + 3] > 127 ? 1 : 0;
        const m = mergeDetail(cur.getContext('2d').getImageData(0, 0, size, size), ai.getContext('2d').getImageData(0, 0, size, size), coverage, { strength, channel });
        const out = canvasOf(size); out.getContext('2d').putImageData(m.data, 0, 0); entries.push({ key, canvas: out });
        kept += m.kept; skipped += m.skipped; cur.width = cur.height = ai.width = ai.height = 0;
      }
      if (!entries.length) throw new Error('没有可细化的 UV 贴图。');
      pushHistory(); layers.push({ id: crypto.randomUUID(), name: channel === 'normal' ? 'UV 细化 · 法线' : 'UV 细化 · 颜色', channel, visible: true, opacity: 1, blend: false, thumbnail: composeEntriesPreview(entries, 128), hasSource: false, sourceUrl: null, entries });
      recompose({ channels: [channel] });
      notify(`UV 细化完成：${kept} 块加了细节，${skipped} 块是大片平面已跳过（不会被乱画）。可调图层不透明度控制强弱。`);
      return { kept, skipped };
    } catch (error) { throw explainGPUError(error, size); } finally { busy = false; }
  }
  // One brush stroke (screen-space RGBA, alpha = coverage) projected from the live camera into the ORM paint layer.
  const ormHistory = [];
  async function paintORM({ image, target = 'roughness', mode = 'paint', aspect }) {
    if (busy) return;
    const usable = records.filter(r => r.uv); if (!usable.length) throw new Error('模型没有 UV。');
    const size = ormOptions.size; busy = true;
    try {
      const img = await imageOf(image);
      camera.updateMatrixWorld(true);
      const res = await bakeProjection({ renderer, meshes: bakeMeshes(null), clipPlane: bakeClip(null), camera, viewportAspect: aspect, image: img, size, channel: 'color', fade: [.05, .25], geoNormalGuard: false });
      ormHistory.push(usable.map(r => ({ r, prev: r.ormPaint ? { size: r.ormPaint.size, data: r.ormPaint.data.slice() } : null }))); if (ormHistory.length > 20) ormHistory.shift();
      for (const e of res) {
        const r = records.find(x => x.key === `${e.mesh.uuid}:${e.materialIndex}`); if (!r) continue;
        if (!r.ormPaint || r.ormPaint.size !== size) r.ormPaint = { size, data: new Uint8ClampedArray(size * size * 4) };
        const d = r.ormPaint.data;
        const sd = e.canvas.getContext('2d').getImageData(0, 0, size, size).data;
        const vi = target === 'roughness' ? 0 : 1, ai = target === 'roughness' ? 2 : 3;
        for (let q = 0; q < d.length; q += 4) {
          const a = sd[q + 3] / 255; if (!a) continue;
          if (mode === 'erase') { d[q + ai] = d[q + ai] * (1 - a); continue; }
          const prevA = d[q + ai] / 255, newA = prevA + a * (1 - prevA);
          d[q + vi] = (d[q + vi] * prevA * (1 - a) + sd[q] * a) / (newA || 1);
          d[q + ai] = newA * 255;
        }
      }
      for (const r of usable) composeORM(r);
      setRender(renderMode); emit();
    } finally { busy = false; }
  }
  function undoORMPaint() { const h = ormHistory.pop(); if (!h) return false; for (const { r, prev } of h) r.ormPaint = prev; records.forEach(composeORM); setRender(renderMode); emit(); return true; }
  function clearORMPaint(target) {
    for (const r of records) { if (!r.ormPaint) continue; const d = r.ormPaint.data, ai = target === 'roughness' ? 2 : 3;
      for (let q = 0; q < d.length; q += 4) d[q + ai] = 0; }
    records.forEach(composeORM); setRender(renderMode); emit();
  }
  /** 将屏幕空间法线雕刻笔触投影到可见模型 UV，并以 RNM 不可变追加到雕刻法线图层（支持 ⌘Z 逐笔撤销与 4K 导出）。 */
  async function paintNormal({ image, aspect, size = 4096, label = '法线雕刻' }) {
    if (busy) return;
    if (!model) throw new Error('请先导入模型。');
    const usable = records.filter(r => r.uv); if (!usable.length) throw new Error('模型没有 UV。');
    checkBakeSize(renderer, size); ensureMemory(size, 'bake');
    busy = true; const previousMode = renderMode;
    try {
      const img = await imageOf(image);
      camera.updateMatrixWorld(true);
      setRender('MAT');
      const res = await bakeProjection({ renderer, meshes: bakeMeshes(null), clipPlane: bakeClip(null), camera, viewportAspect: aspect, image: img, size, channel: 'normal', uvDown, normalSpace: 'tangent', fade: [.05, .25], geoNormalGuard: false, raw: true });
      const prevTop = layers.at(-1);
      const canMerge = !!(prevTop?.isSculptLayer && prevTop.visible && prevTop.entries?.[0]?.canvas?.width === size);
      const entryMap = new Map();
      for (const e of res) {
        entryMap.set(`${e.mesh.uuid}:${e.materialIndex}`, e.data.data);
      }

      const entries = [];
      let paintedPixels = 0;
      for (const r of usable) {
        const prevCanvas = canMerge ? prevTop.entries.find(en => en.key === r.key)?.canvas : null;
        const strokePixels = entryMap.get(r.key) || null;
        if (!prevCanvas && !strokePixels) continue;

        const c = canvasOf(size);
        const ctx = c.getContext('2d');
        if (prevCanvas) ctx.drawImage(prevCanvas, 0, 0, size, size);
        if (strokePixels) {
          const im = ctx.getImageData(0, 0, size, size);
          const d = im.data;
          for (let p = 0; p < d.length; p += 4) {
            const sa = strokePixels[p + 3] / 255;
            if (!sa) continue;
            paintedPixels++;
            const da = d[p + 3] / 255;
            if (!da) {
              d[p] = strokePixels[p];
              d[p + 1] = strokePixels[p + 1];
              d[p + 2] = strokePixels[p + 2];
              d[p + 3] = strokePixels[p + 3];
            } else {
              // 既有雕刻像素上做 RNM 混合与标准 Over Alpha 累积，夹紧 rz 防止正半空间外黑斑
              const tx = d[p] / 127.5 - 1, ty = d[p + 1] / 127.5 - 1, tz = Math.max(0.1, d[p + 2] / 127.5);
              const ux = -(strokePixels[p] / 127.5 - 1), uy = -(strokePixels[p + 1] / 127.5 - 1), uz = Math.max(1e-3, strokePixels[p + 2] / 127.5 - 1);
              const k = (tx * ux + ty * uy + tz * uz) / tz;
              let rx = tx * k - ux, ry = ty * k - uy, rz = Math.max(0.08, tz * k - uz);
              const l = Math.hypot(rx, ry, rz) || 1;
              rx /= l; ry /= l; rz /= l;
              d[p] += ((rx + 1) * 127.5 - d[p]) * sa;
              d[p + 1] += ((ry + 1) * 127.5 - d[p + 1]) * sa;
              d[p + 2] += ((rz + 1) * 127.5 - d[p + 2]) * sa;
              d[p + 3] = Math.round(Math.min(1, da + sa * (1 - da)) * 255);
            }
          }
          ctx.putImageData(im, 0, 0);
        }
        entries.push({ key: r.key, canvas: c });
      }
      if (!entries.length || !paintedPixels) return;

      pushHistory();
      const sculptLayer = {
        id: canMerge ? prevTop.id : crypto.randomUUID(),
        name: `3D 法线雕刻 · ${label}`,
        channel: 'normal',
        visible: true,
        opacity: canMerge ? prevTop.opacity : 1,
        blend: true,
        normalGain: canMerge ? (prevTop.normalGain ?? 1) : 1,
        invertXY: canMerge ? !!prevTop.invertXY : false,
        isSculptLayer: true,
        thumbnail: composeEntriesPreview(entries, 128),
        hasSource: false,
        sourceUrl: null,
        entries,
      };
      if (canMerge) {
        layers = [...layers.slice(0, -1), sculptLayer];
      } else {
        layers.push(sculptLayer);
      }
      recompose({ channels: ['normal'] });
    } catch (error) { throw explainGPUError(error, size); } finally { busy = false; setRender(previousMode); }
  }
  function clearNormalPaint() {
    if (!layers.some(l => l.isSculptLayer)) return false;
    pushHistory();
    layers = layers.filter(l => !l.isSculptLayer);
    recompose({ channels: ['normal'] });
    notify('已清除 3D 法线雕刻笔触。');
    return true;
  }

  const NORMAL_MASK_SIZE = 1024;
  /** 为法线图层初始化全白全显的 1K UV 局部蒙版画布集合。 */
  function ensureLayerMaskEntries(layer) {
    if (layer.maskEntries?.length) return layer.maskEntries;
    const usable = records.filter(r => r.uv);
    layer.maskEntries = usable.map(r => {
      const c = canvasOf(NORMAL_MASK_SIZE);
      const cx = c.getContext('2d');
      cx.fillStyle = 'rgba(255,255,255,1)';
      cx.fillRect(0, 0, NORMAL_MASK_SIZE, NORMAL_MASK_SIZE);
      return { key: r.key, canvas: c };
    });
    return layer.maskEntries;
  }
  /** 压入法线局部蒙版撤销快照（最多保留 15 步）。 */
  function pushLayerMaskUndo(layer) {
    if (!layer.maskEntries?.length) return;
    if (!layer.maskUndo) layer.maskUndo = [];
    const snap = layer.maskEntries.map(e => ({
      key: e.key,
      data: e.canvas.getContext('2d').getImageData(0, 0, e.canvas.width, e.canvas.height).data.slice(),
      width: e.canvas.width,
      height: e.canvas.height,
    }));
    layer.maskUndo.push({ maskZoneSelection: layer.maskZoneSelection ? [...layer.maskZoneSelection] : null, snap });
    if (layer.maskUndo.length > 15) layer.maskUndo.shift();
  }
  /** 将 3D 视口蒙版笔刷涂抹/擦除投影到目标法线图层的局部 UV 蒙版（非破坏性，只控制该法线层哪里立体、哪里抹平）。 */
  async function paintLayerMask({ layerId, image, mode = 'erase', aspect }) {
    if (busy) return false;
    if (!model) throw new Error('请先导入模型。');
    const layer = layers.find(l => l.id === layerId && l.channel === 'normal');
    if (!layer) throw new Error('请先在右侧「图层」中选中一个法线图层。');
    const usable = records.filter(r => r.uv);
    if (!usable.length) throw new Error('模型没有 UV。');

    busy = true;
    try {
      const img = await imageOf(image);
      camera.updateMatrixWorld(true);
      const res = await bakeProjection({
        renderer,
        meshes: bakeMeshes(null),
        clipPlane: bakeClip(null),
        camera,
        viewportAspect: aspect,
        image: img,
        size: NORMAL_MASK_SIZE,
        channel: 'color',
        uvDown,
        fade: [.05, .25],
        geoNormalGuard: false,
        raw: true,
      });
      ensureLayerMaskEntries(layer);
      pushLayerMaskUndo(layer);

      let touched = 0;
      for (const e of res) {
        const key = `${e.mesh.uuid}:${e.materialIndex}`;
        const mEntry = layer.maskEntries.find(m => m.key === key);
        if (!mEntry) continue;
        const mctx = mEntry.canvas.getContext('2d');
        const mImg = mctx.getImageData(0, 0, NORMAL_MASK_SIZE, NORMAL_MASK_SIZE);
        const md = mImg.data;
        const sd = e.data.data;
        for (let q = 0; q < md.length; q += 4) {
          const sa = sd[q + 3] / 255;
          if (!sa) continue;
          const prevA = md[q + 3];
          md[q] = md[q + 1] = md[q + 2] = 255;
          md[q + 3] = mode === 'erase'
            ? Math.round(prevA * (1 - sa))
            : Math.round(prevA + sa * (255 - prevA));
          touched += 1;
        }
        mctx.putImageData(mImg, 0, 0);
      }
      if (touched) recompose({ channels: ['normal'] });
      else emit();
      return touched > 0;
    } finally {
      busy = false;
    }
  }
  /** 一键将法线图层的局部蒙版全涂白（255=全显示）或全涂黑（0=全抹平，只刷局部）。 */
  function fillLayerMask(layerId, value = 255) {
    const layer = layers.find(l => l.id === layerId && l.channel === 'normal');
    if (!layer) return false;
    ensureLayerMaskEntries(layer);
    pushLayerMaskUndo(layer);
    layer.maskZoneSelection = null;
    const alpha = Math.max(0, Math.min(255, Math.round(value))) / 255;
    for (const e of layer.maskEntries) {
      const ctx = e.canvas.getContext('2d');
      ctx.clearRect(0, 0, e.canvas.width, e.canvas.height);
      if (alpha > 0) {
        ctx.fillStyle = `rgba(255,255,255,${alpha})`;
        ctx.fillRect(0, 0, e.canvas.width, e.canvas.height);
      }
    }
    recompose({ channels: ['normal'] });
    notify(alpha <= 0 ? '已将该法线层设为全平，请用画笔刷出需要立体的刺绣或金属部位。' : '已重置蒙版为全图显示。');
    return true;
  }
  /** 反转法线图层当前局部蒙版（立体区与平区互换）。 */
  function invertLayerMask(layerId) {
    const layer = layers.find(l => l.id === layerId && l.channel === 'normal');
    if (!layer) return false;
    ensureLayerMaskEntries(layer);
    pushLayerMaskUndo(layer);
    layer.maskZoneSelection = null;
    for (const e of layer.maskEntries) {
      const ctx = e.canvas.getContext('2d');
      const img = ctx.getImageData(0, 0, e.canvas.width, e.canvas.height);
      const d = img.data;
      for (let q = 0; q < d.length; q += 4) {
        d[q] = d[q + 1] = d[q + 2] = 255;
        d[q + 3] = 255 - d[q + 3];
      }
      ctx.putImageData(img, 0, 0);
    }
    recompose({ channels: ['normal'] });
    notify('已反转法线局部蒙版选区。');
    return true;
  }
  /** 撤销上一步法线局部蒙版画笔或填充操作。 */
  function undoLayerMask(layerId) {
    const layer = layers.find(l => l.id === layerId && l.channel === 'normal');
    const item = layer?.maskUndo?.pop();
    if (!item) return false;
    ensureLayerMaskEntries(layer);
    layer.maskZoneSelection = item.maskZoneSelection ? [...item.maskZoneSelection] : null;
    for (const s of item.snap) {
      const e = layer.maskEntries.find(m => m.key === s.key);
      if (!e) continue;
      e.canvas.width = s.width;
      e.canvas.height = s.height;
      const ctx = e.canvas.getContext('2d');
      ctx.putImageData(new ImageData(s.data, s.width, s.height), 0, 0);
    }
    recompose({ channels: ['normal'] });
    notify('已撤销上一步蒙版调整。');
    return true;
  }
  /** 根据模型颜色材质分区掩膜一键过滤法线生效区域（可保留金属扣/刺绣，跳过平面布料印花）。 */
  function applyZonesToLayerMask(layerId, allowedIndices = null) {
    const layer = layers.find(l => l.id === layerId && l.channel === 'normal');
    if (!layer) throw new Error('请先选中一个法线图层。');
    if (!zones) computeZones({ count: 6 });
    if (!zones?.params?.length) throw new Error('未能分析出有效材质分区。');

    const total = zones.params.length;
    const allowedSet = new Set(
      Array.isArray(allowedIndices)
        ? allowedIndices.map(Number)
        : zones.params.map((_, i) => i)
    );
    ensureLayerMaskEntries(layer);
    pushLayerMaskUndo(layer);
    layer.maskZoneSelection = [...allowedSet].filter(i => i >= 0 && i < total);

    for (const r of records.filter(x => x.uv)) {
      const mEntry = layer.maskEntries.find(m => m.key === r.key);
      if (!mEntry) continue;
      const zN = r.zoneSmall?.size || NORMAL_MASK_SIZE;
      const zData = r.zoneSmall?.data;
      const rawC = canvasOf(zN);
      const rawCtx = rawC.getContext('2d');
      const img = rawCtx.createImageData(zN, zN);
      const d = img.data;
      if (zData) {
        for (let i = 0, q = 0; i < zData.length; i++, q += 4) {
          const on = allowedSet.has(zData[i]);
          d[q] = d[q + 1] = d[q + 2] = 255;
          d[q + 3] = on ? 255 : 0;
        }
      } else {
        d.fill(255);
      }
      rawCtx.putImageData(img, 0, 0);

      // 对材质分区交界做 2px 轻柔羽化，避免陡峭台阶出现锯齿边界
      const outCtx = mEntry.canvas.getContext('2d');
      outCtx.save();
      outCtx.clearRect(0, 0, NORMAL_MASK_SIZE, NORMAL_MASK_SIZE);
      outCtx.filter = 'blur(2px)';
      outCtx.drawImage(rawC, 0, 0, NORMAL_MASK_SIZE, NORMAL_MASK_SIZE);
      outCtx.restore();
      const sm = outCtx.getImageData(0, 0, NORMAL_MASK_SIZE, NORMAL_MASK_SIZE);
      for (let q = 0; q < sm.data.length; q += 4) sm.data[q] = sm.data[q + 1] = sm.data[q + 2] = 255;
      outCtx.putImageData(sm, 0, 0);
      rawC.width = rawC.height = 0;
    }

    recompose({ channels: ['normal'] });
    return getZones();
  }
  /** 为材质记录构建并懒缓存 1K 规格化 UV 网格线框透明画布。 */
  function buildUvWireframeCanvas(record, size = NORMAL_MASK_SIZE) {
    if (record.uvWireframeCanvas && record.uvWireframeCanvas.width === size) {
      return record.uvWireframeCanvas;
    }
    const c = canvasOf(size);
    const x = c.getContext('2d');
    const g = record.mesh.geometry;
    const uv = g.attributes.uv;
    const idx = g.index;
    if (uv) {
      x.strokeStyle = 'rgba(255, 255, 255, 0.34)';
      x.lineWidth = 0.75;
      x.beginPath();
      const groups = g.groups.length
        ? g.groups.filter(gr => gr.materialIndex === record.index)
        : [{ start: 0, count: idx ? idx.count : uv.count }];
      for (const gr of groups) {
        for (let t = gr.start; t < gr.start + gr.count; t += 3) {
          for (let k = 0; k < 3; k++) {
            const v = idx ? idx.getX(t + k) : t + k;
            const px = uv.getX(v) * size;
            const py = (1 - uv.getY(v)) * size;
            if (k) x.lineTo(px, py);
            else x.moveTo(px, py);
          }
          x.closePath();
        }
      }
      x.stroke();
    }
    record.uvWireframeCanvas = c;
    return c;
  }
  /** 获取指定法线图层的 2D UV 蒙版编辑上下文（颜色/法线底图、当前蒙版、UV 线框与 UV 岛索引）。 */
  function getLayerMaskUvContext(layerId, recordKey = null) {
    if (!model) return null;
    const layer = layers.find(l => l.id === layerId && l.channel === 'normal');
    if (!layer) return null;
    const usable = records.filter(r => r.uv);
    if (!usable.length) return null;
    ensureLayerMaskEntries(layer);
    const activeRecord = (recordKey && usable.find(r => r.key === recordKey)) || usable[0];

    if (!activeRecord.uvIslandData || activeRecord.uvIslandData.size !== NORMAL_MASK_SIZE) {
      activeRecord.uvIslandData = buildUvIslandMap(activeRecord.mesh.geometry, activeRecord.index, NORMAL_MASK_SIZE);
    }
    const wireframeCanvas = buildUvWireframeCanvas(activeRecord, NORMAL_MASK_SIZE);

    const colorSig = [
      shadeOptions.on ? `${shadeOptions.opacity}:${shadeOptions.cavity}:${shadeOptions.edge}` : 'noShade',
      ...layers.filter(l => l.channel === 'color' && l.visible && l.entries.some(e => e.key === activeRecord.key))
        .map(l => `${l.id}:${l.opacity}`),
    ].join('|');
    if (!activeRecord.uvColorPreviewCanvas || activeRecord.uvColorPreviewSig !== colorSig) {
      activeRecord.uvColorPreviewCanvas = colorSource(activeRecord, NORMAL_MASK_SIZE);
      activeRecord.uvColorPreviewSig = colorSig;
    }

    if (!activeRecord.uvNormalPreviewCanvas || activeRecord.uvNormalPreviewCanvas.width !== NORMAL_MASK_SIZE) {
      activeRecord.uvNormalPreviewCanvas = canvasOf(NORMAL_MASK_SIZE);
    }
    const normCtx = activeRecord.uvNormalPreviewCanvas.getContext('2d');
    normCtx.clearRect(0, 0, NORMAL_MASK_SIZE, NORMAL_MASK_SIZE);
    const hasNormLayers = activeRecord.normalCanvas && layers.some(l => l.channel === 'normal' && l.visible && l.entries.some(e => e.key === activeRecord.key));
    if (hasNormLayers) {
      normCtx.drawImage(activeRecord.normalCanvas, 0, 0, NORMAL_MASK_SIZE, NORMAL_MASK_SIZE);
    } else {
      drawOriginal(activeRecord, 'normal', activeRecord.uvNormalPreviewCanvas);
    }

    const maskCanvas = layer.maskEntries.find(m => m.key === activeRecord.key)?.canvas || null;
    return {
      layerId: layer.id,
      uvDown,
      records: usable.map((r, i) => ({
        key: r.key,
        label: r.material?.name || r.mesh?.name || `材质 ${i + 1}`,
      })),
      activeKey: activeRecord.key,
      colorCanvas: activeRecord.uvColorPreviewCanvas,
      normalCanvas: activeRecord.uvNormalPreviewCanvas,
      maskCanvas,
      wireframeCanvas,
      islandData: activeRecord.uvIslandData,
    };
  }
  /** 在 2D UV 空间内按 UV 岛编号整块擦除或恢复法线图层局部蒙版。 */
  function applyUvIslandToLayerMask({ layerId, recordKey = null, islandId, mode = 'erase' } = {}) {
    if (!model) throw new Error('请先导入模型。');
    const layer = layers.find(l => l.id === layerId && l.channel === 'normal');
    if (!layer) throw new Error('请先选中一个法线图层。');
    const usable = records.filter(r => r.uv);
    const record = (recordKey && usable.find(r => r.key === recordKey)) || usable[0];
    if (!record) throw new Error('模型没有可用的 UV 材质。');
    ensureLayerMaskEntries(layer);
    if (!record.uvIslandData || record.uvIslandData.size !== NORMAL_MASK_SIZE) {
      record.uvIslandData = buildUvIslandMap(record.mesh.geometry, record.index, NORMAL_MASK_SIZE);
    }
    const mEntry = layer.maskEntries.find(m => m.key === record.key);
    if (!mEntry) return { changed: 0, islandId };
    pushLayerMaskUndo(layer);
    const mctx = mEntry.canvas.getContext('2d');
    const img = mctx.getImageData(0, 0, NORMAL_MASK_SIZE, NORMAL_MASK_SIZE);
    const changed = applyUvIslandMask(img.data, record.uvIslandData.map, Number(islandId), mode);
    if (changed > 0) {
      mctx.putImageData(img, 0, 0);
      recompose({ channels: ['normal'] });
    } else {
      layer.maskUndo?.pop();
    }
    return { changed, islandId };
  }
  /** 将 2D UV 画布上的柔边笔触直接写入法线图层蒙版并实时同步 3D 模型。 */
  function paintLayerMask2D({ layerId, recordKey = null, points = [], radiusNorm = 0.03, hardness = 0.35, flow = 0.85, mode = 'erase' } = {}) {
    if (!model) throw new Error('请先导入模型。');
    const layer = layers.find(l => l.id === layerId && l.channel === 'normal');
    if (!layer) throw new Error('请先选中一个法线图层。');
    if (!Array.isArray(points) || !points.length) return { touched: 0 };
    const usable = records.filter(r => r.uv);
    const record = (recordKey && usable.find(r => r.key === recordKey)) || usable[0];
    if (!record) throw new Error('模型没有可用的 UV 材质。');
    ensureLayerMaskEntries(layer);
    const mEntry = layer.maskEntries.find(m => m.key === record.key);
    if (!mEntry) return { touched: 0 };

    const canonicalPoints = points.map(p => ({
      x: Math.max(0, Math.min(NORMAL_MASK_SIZE, Number(p.u) * NORMAL_MASK_SIZE)),
      y: Math.max(0, Math.min(NORMAL_MASK_SIZE, (uvDown ? (1 - Number(p.v)) : Number(p.v)) * NORMAL_MASK_SIZE)),
    }));
    const radius = Math.max(2, (Number(radiusNorm) || 0.03) * NORMAL_MASK_SIZE);

    pushLayerMaskUndo(layer);
    const mctx = mEntry.canvas.getContext('2d');
    const img = mctx.getImageData(0, 0, NORMAL_MASK_SIZE, NORMAL_MASK_SIZE);
    const touched = drawUvBrushMaskStroke(img.data, NORMAL_MASK_SIZE, canonicalPoints, { radius, hardness, flow, mode });
    if (touched > 0) {
      mctx.putImageData(img, 0, 0);
      recompose({ channels: ['normal'] });
    } else {
      layer.maskUndo?.pop();
    }
    return { touched };
  }
  function setOrbit(on) { if (!viewLock) controls.enabled = on; }
  function setShadeOptions(patch) {
    Object.assign(shadeOptions, patch);
    if ('cavity' in patch || 'edge' in patch) for (const r of records) if (r.shadeData) r.shadeCanvas = buildShadeCanvas({ ...r.shadeData, cavity: shadeOptions.cavity, edge: shadeOptions.edge });
    recompose({ channels: ['color'] }); return { ...shadeOptions };
  }
  async function bakeAOMap({ size = ormOptions.size, samples = 96 } = {}) {
    if (busy) throw new Error('正在处理贴图，请稍候。');
    checkBakeSize(renderer, size); ensureMemory(size, 'bake'); busy = true;
    try {
      const t = performance.now(), maps = await bakeAO({ renderer, meshes: meshes.filter(m => m.visible), size, samples });
      for (const r of records) if (maps.has(r.key)) r.aoCanvas = maps.get(r.key);
      recompose({ forceORM: true }); notify(`已烘焙 ${size}×${size} AO（${samples} 个方向），用时 ${((performance.now() - t) / 1000).toFixed(1)} 秒。`);
      return { size, ms: performance.now() - t };
    } catch (error) { throw explainGPUError(error, size); } finally { busy = false; }
  }
  function uvMask(record, size) {
    const c = canvasOf(size), x = c.getContext('2d'), g = record.mesh.geometry, uv = g.attributes.uv, idx = g.index;
    x.fillStyle = '#fff'; x.beginPath();
    const groups = g.groups.length ? g.groups.filter(gr => gr.materialIndex === record.index) : [{ start: 0, count: idx ? idx.count : uv.count }];
    for (const gr of groups) for (let t = gr.start; t < gr.start + gr.count; t += 3) {
      for (let k = 0; k < 3; k++) { const v = idx ? idx.getX(t + k) : t + k, px = uv.getX(v) * size, py = (1 - uv.getY(v)) * size; k ? x.lineTo(px, py) : x.moveTo(px, py); }
      x.closePath();
    }
    x.fill(); return c;
  }
  function colorSource(record, size) { const c = canvasOf(size); if (record.colorCanvas && layers.some(l => l.channel === 'color' && l.visible && l.entries.some(e => e.key === record.key))) c.getContext('2d').drawImage(record.colorCanvas, 0, 0, size, size); else drawOriginal(record, 'color', c); return c; }
  // Guesses PBR values from a cluster colour; every value stays editable.
  function guessMaterial([r, g, b]) {
    const max = Math.max(r, g, b) / 255, min = Math.min(r, g, b) / 255, sat = max ? (max - min) / max : 0;
    let hue = 0; if (max !== min) { const d = (max - min) * 255; hue = max * 255 === r ? ((g - b) / d) % 6 : max * 255 === g ? (b - r) / d + 2 : (r - g) / d + 4; hue = (hue * 60 + 360) % 360; }
    // Real PBR metalness is 0 or 1; the zone's roughness carries the look. Every value stays editable.
    if (sat > .28 && hue >= 25 && hue <= 62 && max > .45) return { label: '金', metal: 1, rough: .32 };
    if (sat > .22 && sat < .65 && hue < 45 && max > .33) return { label: '铜', metal: 1, rough: .48 };
    if (sat > .22 && hue < 45) return { label: '木 / 皮革', metal: 0, rough: .72 };
    if (sat < .16 && max > .6) return { label: '银', metal: 1, rough: .3 };
    if (max < .22) return { label: '黑铁', metal: 1, rough: .62 };
    if (sat < .16) return { label: '灰铁', metal: 1, rough: .5 };
    return { label: '其他（非金属）', metal: 0, rough: .65 };
  }
  // Material zones from the current colour texture: k-means in RGB over UV-covered texels.
  function computeZones({ count = 6 } = {}) {
    const usable = records.filter(r => r.uv); if (!usable.length) throw new Error('模型没有 UV。');
    const N = 1024, samples = [];
    for (const r of usable) {
      const col = colorSource(r, N).getContext('2d').getImageData(0, 0, N, N).data, mask = uvMask(r, N).getContext('2d').getImageData(0, 0, N, N).data;
      for (let i = 0; i < N * N; i += 7) if (mask[i * 4 + 3] > 127) samples.push(...zoneFeature(col, i * 4));
    }
    const n = samples.length / 3; if (n < count * 10) throw new Error('可用颜色太少，无法分材质。');
    let centers = []; // k-means++ style spread init by luminance order
    const order = [...Array(n).keys()].sort((a, b) => (samples[a * 3] + samples[a * 3 + 1] + samples[a * 3 + 2]) - (samples[b * 3] + samples[b * 3 + 1] + samples[b * 3 + 2]));
    for (let k = 0; k < count; k++) { const i = order[Math.floor((k + .5) / count * n)]; centers.push([samples[i * 3], samples[i * 3 + 1], samples[i * 3 + 2]]); }
    const assign = new Uint8Array(n);
    for (let it = 0; it < 12; it++) {
      const sum = centers.map(() => [0, 0, 0, 0]);
      for (let i = 0; i < n; i++) {
        let best = 0, bd = Infinity; const r = samples[i * 3], g = samples[i * 3 + 1], b = samples[i * 3 + 2];
        for (let k = 0; k < count; k++) { const c = centers[k], d = (r - c[0]) ** 2 + (g - c[1]) ** 2 + (b - c[2]) ** 2; if (d < bd) { bd = d; best = k; } }
        assign[i] = best; const s0 = sum[best]; s0[0] += r; s0[1] += g; s0[2] += b; s0[3]++;
      }
      centers = sum.map((s0, k) => s0[3] ? [s0[0] / s0[3], s0[1] / s0[3], s0[2] / s0[3]] : centers[k]);
    }
    const share = centers.map(() => 0), rgb = centers.map(() => [0, 0, 0]);
    for (let i = 0; i < n; i++) share[assign[i]]++;
    // Report each cluster by its mean real colour (features are not RGB).
    for (const r of usable) { const col = colorSource(r, N).getContext('2d').getImageData(0, 0, N, N).data, mask = uvMask(r, N).getContext('2d').getImageData(0, 0, N, N).data;
      for (let i = 0; i < N * N; i += 7) if (mask[i * 4 + 3] > 127) { const f = zoneFeature(col, i * 4); let best = 0, bd = Infinity; for (let k = 0; k < count; k++) { const c = centers[k], d = (f[0] - c[0]) ** 2 + (f[1] - c[1]) ** 2 + (f[2] - c[2]) ** 2; if (d < bd) { bd = d; best = k; } } rgb[best][0] += col[i * 4]; rgb[best][1] += col[i * 4 + 1]; rgb[best][2] += col[i * 4 + 2]; } }
    const mean = rgb.map((c, k) => share[k] ? c.map(v => Math.round(v / share[k])) : [128, 128, 128]);
    zones = { features: centers, centers: mean, params: mean.map(c => guessMaterial(c)), share: share.map(v => v / n) };
    // Clusters that guessed the same material are one zone for the artist; keep the first, fold the rest into it.
    const keep = [], remap = [];
    zones.params.forEach((pp, k) => { const j = keep.findIndex(i => zones.params[i].label === pp.label); if (j < 0) { remap[k] = keep.length; keep.push(k); } else { remap[k] = j; } });
    if (keep.length < zones.params.length) {
      const share2 = keep.map(() => 0); zones.share.forEach((v, k) => share2[remap[k]] += v);
      zones = { features: zones.features, remap, centers: keep.map(i => zones.centers[i]), params: keep.map(i => ({ ...zones.params[i] })), share: share2 };
    }
    labelZones(); recompose({ forceORM: true }); notify(`已按颜色分出 ${zones.params.length} 种材质，可逐个调整金属度和粗糙度。`);
    return getZones();
  }
  // Lightness plus strongly weighted chroma, so gold vs silver separates before light vs dark silver.
  function zoneFeature(d, p) {
    const r = d[p] / 255, g = d[p + 1] / 255, b = d[p + 2] / 255, L = .299 * r + .587 * g + .114 * b;
    return [L * 100, (r - g) * 260, ((r + g) / 2 - b) * 260];
  }
  function labelZones() {
    const size = ormOptions.size, N = 1024, F = zones.features;
    for (const r of records.filter(x => x.uv)) {
      const d = colorSource(r, N).getContext('2d').getImageData(0, 0, N, N).data, small = new Uint8Array(N * N);
      const remap = zones.remap;
      for (let i = 0; i < small.length; i++) { const f = zoneFeature(d, i * 4); let best = 0, bd = Infinity; for (let k = 0; k < F.length; k++) { const c = F[k], dd = (f[0] - c[0]) ** 2 + (f[1] - c[1]) ** 2 + (f[2] - c[2]) ** 2; if (dd < bd) { bd = dd; best = k; } } small[i] = remap ? remap[best] : best; }
      // 5×5 majority filter removes speckle so each zone is a clean region.
      const zoneCount = zones.params.length, clean = new Uint8Array(N * N), votes = new Uint16Array(zoneCount);
      for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
        votes.fill(0);
        for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) { const yy = Math.min(N - 1, Math.max(0, y + dy)), xx = Math.min(N - 1, Math.max(0, x + dx)); votes[small[yy * N + xx]]++; }
        let best = 0; for (let k = 1; k < zoneCount; k++) if (votes[k] > votes[best]) best = k; clean[y * N + x] = best;
      }
      removeSmallIslands(clean, N, Math.round(N * N * .0004));
      r.zoneSmall = { data: clean, size: N };
      const labels = new Uint8Array(size * size), s0 = N / size;
      for (let y = 0; y < size; y++) { const row = Math.floor(y * s0) * N; for (let x = 0; x < size; x++) labels[y * size + x] = clean[row + Math.floor(x * s0)]; }
      r.zoneLabels = labels;
    }
  }
  // Regions smaller than minArea take the label that surrounds them most, so one casting stays one material.
  function removeSmallIslands(labels, N, minArea) {
    const seen = new Uint8Array(N * N), stack = new Int32Array(N * N), members = [];
    for (let start = 0; start < labels.length; start++) {
      if (seen[start]) continue;
      const k = labels[start]; let top = 0; stack[top++] = start; seen[start] = 1; members.length = 0;
      const border = new Map();
      while (top) {
        const i = stack[--top]; members.push(i); const x = i % N;
        for (const j of [x > 0 ? i - 1 : -1, x < N - 1 ? i + 1 : -1, i >= N ? i - N : -1, i < N * N - N ? i + N : -1]) {
          if (j < 0) continue;
          if (labels[j] === k) { if (!seen[j]) { seen[j] = 1; stack[top++] = j; } } else border.set(labels[j], (border.get(labels[j]) || 0) + 1);
        }
      }
      if (members.length < minArea && border.size) { let best = -1, bc = -1; for (const [l, c] of border) if (c > bc) { bc = c; best = l; } for (const i of members) labels[i] = best; }
    }
  }
  // 评估图片与模型 UV 布局的吻合度（0–1）；兼容带接缝 padding 的标准 2 的幂次导出 UV 贴图。
  async function uvMatchScore(url, name = '') {
    const image = await imageOf(url);
    const w = image.naturalWidth, h = image.naturalHeight;
    if (Math.abs(w - h) > 2) return 0;
    const isPow2UV = [1024, 2048, 4096, 8192].includes(w);
    if (isPow2UV && /(?:^|[_\-\s])(basecolor|albedo|diffuse|normal|emissive|orm|roughness|metalness|uv|颜色|法线|自发光)(?:[_\-\s\.]|$)/i.test(String(name))) return 0.92;
    const N = 256, usable = records.filter(r => r.uv); if (!usable.length) return 0;
    const uvC = canvasOf(N), ux = uvC.getContext('2d'); for (const r of usable) ux.drawImage(uvMask(r, N), 0, 0);
    if (uvDown) flipCanvas(uvC);
    const um = ux.getImageData(0, 0, N, N).data, ic = canvasOf(N), ix = ic.getContext('2d'); ix.drawImage(image, 0, 0, N, N); const im = ix.getImageData(0, 0, N, N).data;
    const bg = [im[0], im[1], im[2]]; let inter = 0, uni = 0;
    for (let i = 0; i < N * N; i++) { const p = i * 4, content = im[p + 3] > 20 && (Math.abs(im[p] - bg[0]) + Math.abs(im[p + 1] - bg[1]) + Math.abs(im[p + 2] - bg[2]) > 18 || im[p + 3] < 250 && im[p + 3] > 20), uvOn = um[p + 3] > 127; if (content && uvOn) inter++; if (content || uvOn) uni++; }
    uvC.width = uvC.height = ic.width = ic.height = 0;
    return uni ? inter / uni : 0;
  }
  // Lights up one zone on the model (emissive overlay) so artists can see what a slider row controls.
  let highlight = null;
  function highlightZone(k) {
    for (const r of records) {
      r.material.emissiveMap?.userData?.zoneHighlight && r.material.emissiveMap.dispose();
      if (k == null || !r.zoneLabels) { r.material.emissiveMap = r.emissiveTexture && layers.some(l => l.channel === 'emissive' && l.visible) ? r.emissiveTexture : (r.original.emissiveMap || null); if (r.material.emissiveMap === r.emissiveTexture && r.emissiveTexture) { r.material.emissive.set(0xffffff); r.material.emissiveIntensity = emissiveStrength; } else r.material.emissive?.copy(r.original.emissive || new THREE.Color(0)); r.material.needsUpdate = true; continue; }
      const size = Math.sqrt(r.zoneLabels.length), N = 1024, step = size / N, c = canvasOf(N), x = c.getContext('2d'), im = x.createImageData(N, N);
      for (let y = 0; y < N; y++) for (let xx = 0; xx < N; xx++) { const on = r.zoneLabels[Math.floor(y * step) * size + Math.floor(xx * step)] === k, p = (y * N + xx) * 4; im.data[p] = im.data[p + 1] = im.data[p + 2] = on ? 255 : 0; im.data[p + 3] = 255; }
      x.putImageData(im, 0, 0);
      const t = canvasTexture(c, true); t.userData.zoneHighlight = true;
      r.material.emissiveMap = t; r.material.emissive.set(0xee9274); r.material.emissiveIntensity = .9; r.material.needsUpdate = true;
    }
    highlight = k;
  }
  function getZones() { return zones && zones.centers.map((c, i) => ({ index: i, color: `rgb(${c.join(',')})`, share: zones.share[i], ...zones.params[i] })); }
  function setZone(i, patch) { if (!zones?.params[i]) return; Object.assign(zones.params[i], patch); records.forEach(composeORM); setRender(renderMode); emit(); }
  function setORMOptions(patch) { Object.assign(ormOptions, patch); records.forEach(composeORM); setRender(renderMode); emit(); }
  function drawORMBase(record, canvas) {
    const size = canvas.width, ctx = canvas.getContext('2d'), o = record.original, src = record.ormBase || o.roughnessMap?.image || o.metalnessMap?.image;
    if (src) {
      ctx.save(); const map = record.ormBase ? null : (o.roughnessMap || o.metalnessMap);
      if (map?.flipY === false) { ctx.translate(0, size); ctx.scale(1, -1); }
      ctx.drawImage(src, 0, 0, size, size); ctx.restore();
      if (!record.ormBase && (o.roughness !== 1 || o.metalness !== 1 || !o.roughnessMap || !o.metalnessMap)) {
        const im = ctx.getImageData(0, 0, size, size), p = im.data;
        for (let i = 0; i < p.length; i += 4) { p[i + 1] = o.roughnessMap ? p[i + 1] * o.roughness : o.roughness * 255; p[i + 2] = o.metalnessMap ? p[i + 2] * o.metalness : o.metalness * 255; if (!o.aoMap) p[i] = 255; }
        ctx.putImageData(im, 0, 0);
      }
    } else { ctx.fillStyle = `rgb(255,${Math.round(o.roughness * 255)},${Math.round(o.metalness * 255)})`; ctx.fillRect(0, 0, size, size); }
  }
  function composeORM(record) {
    const active = record.ormBase || record.aoCanvas || (zones && ormOptions.useZones && record.zoneLabels) || record.ormPaint;
    if (!active) { for (const k of ['aoMap', 'roughnessMap', 'metalnessMap']) record.material[k] = record.original[k]; record.material.roughness = record.original.roughness; record.material.metalness = record.original.metalness; return; }
    const size = ormOptions.size, canvas = record.ormCanvas && record.ormCanvas.width === size ? record.ormCanvas : canvasOf(size); record.ormCanvas = canvas;
    drawORMBase(record, canvas);
    const ctx = canvas.getContext('2d'), im = ctx.getImageData(0, 0, size, size), p = im.data;
    let ao = null; if (record.aoCanvas) { const t = canvasOf(size); t.getContext('2d').drawImage(record.aoCanvas, 0, 0, size, size); ao = t.getContext('2d').getImageData(0, 0, size, size).data; t.width = t.height = 0; }
    const hasZones = !!(zones && ormOptions.useZones && (record.zoneSmall || record.zoneLabels?.length === size * size));
    const params = zones?.params;
    // 在 1024 分辨率上生成分区 Roughness(G) / Metalness(B) 并轻度柔化边界，再双线性放大到 4K，
    // 消除硬标签最近邻放大导致的矩形马赛克反光块。
    let zoneSoft = null;
    if (hasZones && params) {
      const zN = record.zoneSmall ? record.zoneSmall.size : 1024;
      const zData = record.zoneSmall ? record.zoneSmall.data : null;
      const smallC = canvasOf(zN), smallX = smallC.getContext('2d'), smallIm = smallX.createImageData(zN, zN), sd = smallIm.data;
      const step = size / zN;
      for (let y = 0; y < zN; y++) for (let x = 0; x < zN; x++) {
        const idx = zData ? zData[y * zN + x] : record.zoneLabels[Math.floor(y * step) * size + Math.floor(x * step)];
        const z = params[idx] || params[0];
        const o = (y * zN + x) * 4;
        sd[o] = 0;
        sd[o + 1] = Math.round(Math.max(0, Math.min(1, z.rough)) * 255);
        sd[o + 2] = Math.round(Math.max(0, Math.min(1, z.metal)) * 255);
        sd[o + 3] = 255;
      }
      smallX.putImageData(smallIm, 0, 0);
      const blurC = canvasOf(zN), blurX = blurC.getContext('2d');
      blurX.filter = 'blur(2px)';
      blurX.drawImage(smallC, 0, 0);
      const upC = canvasOf(size), upX = upC.getContext('2d');
      upX.imageSmoothingEnabled = true;
      upX.imageSmoothingQuality = 'high';
      upX.drawImage(blurC, 0, 0, size, size);
      zoneSoft = upX.getImageData(0, 0, size, size).data;
      smallC.width = smallC.height = blurC.width = blurC.height = upC.width = upC.height = 0;
    }
    let col = null; if (zoneSoft && ormOptions.wear > 0) { const cc = colorSource(record, size); col = cc.getContext('2d').getImageData(0, 0, size, size).data; cc.width = cc.height = 0; }
    for (let i = 0, q = 0; q < p.length; i++, q += 4) {
      if (ao) { const v = ao[q] / 255; p[q] = 255 * Math.pow(1 - (1 - v) * Math.min(1, ormOptions.aoStrength), Math.max(1, ormOptions.aoStrength)); }
      if (zoneSoft) {
        const zRough = zoneSoft[q + 1] / 255, zMetal = zoneSoft[q + 2] / 255, k = ormOptions.zoneStrength;
        p[q + 2] = zMetal * 255 * k + p[q + 2] * (1 - k) * (zMetal > .5 ? 1 : .2);
        const detail = (p[q + 1] - 128) * .35;
        const lum = col ? (col[q] * .299 + col[q + 1] * .587 + col[q + 2] * .114) / 255 : .5;
        p[q + 1] = Math.max(0, Math.min(255, zRough * 255 + detail * (1 - k * .5) + (.5 - lum) * 60 * ormOptions.wear));
        if (ao) p[q + 1] = Math.min(255, p[q + 1] + (255 - ao[q]) * .25 * (.4 + ormOptions.wear));
      }
      p[q + 3] = 255;
    }
    // Brush strokes sit on top of everything else: R = roughness value, G = metalness value, B/A = their coverage.
    // Stored as a raw array: a canvas premultiplies by alpha and would erase values where coverage is 0.
    if (record.ormPaint && record.ormPaint.size === size) {
      const pd = record.ormPaint.data;
      for (let q = 0; q < p.length; q += 4) {
        const ar = pd[q + 2] / 255, am = pd[q + 3] / 255;
        if (ar) p[q + 1] += (pd[q] - p[q + 1]) * ar;
        if (am) p[q + 2] += (pd[q + 1] - p[q + 2]) * am;
      }
    }
    ctx.putImageData(im, 0, 0);
    if (!record.ormTexture || record.ormTexture.image !== canvas) { record.ormTexture?.dispose(); record.ormTexture = canvasTexture(canvas, false); }
    record.ormTexture.needsUpdate = true;
    const m = record.material; m.aoMap = m.roughnessMap = m.metalnessMap = record.ormTexture; m.roughness = 1; m.metalness = 1; m.aoMapIntensity = 1; m.needsUpdate = true;
  }
  function capture() { renderer.render(scene, viewLock ? framedCamera(viewLock.camera) : camera); return renderer.domElement.toDataURL('image/png'); }
  // A size² RGBA canvas costs 4 bytes/px in CPU memory and again as a GPU texture (+1/3 for mipmaps).
  function memoryEstimate(size) {
    const layer = size * size * 4, uvCount = records.filter(r => r.uv).length || 1;
    return { perCanvasMB: Math.round(layer / 2 ** 20), bakePeakMB: Math.round((layer * 2.25 + layer * 2 * uvCount) / 2 ** 20), deviceGB: navigator.deviceMemory || null };
  }
  function ensureMemory(size, purpose) {
    const estimate = memoryEstimate(size);
    // navigator.deviceMemory is capped at 8 (GB) by browsers; only refuse when it reports clearly too little.
    if (size >= 8192 && estimate.deviceGB && estimate.deviceGB < 8) throw new Error(`本机报告内存约 ${estimate.deviceGB} GB，8K ${purpose === 'export' ? '导出' : '烘焙'}峰值约需 ${estimate.bakePeakMB} MB，容易失败。请改用 4K。`);
    return estimate;
  }
  function explainGPUError(error, size) {
    const gl = renderer.getContext();
    if (gl.isContextLost()) return new Error(`显卡上下文丢失，${size}×${size} 烘焙失败（通常是显存不足）。请先导出 GLB 保存，再刷新页面并改用较低尺寸。`);
    if (/memory|allocation|RangeError/i.test(`${error?.name} ${error?.message}`)) return new Error(`内存不足，${size}×${size} 处理失败。请关闭其他标签页，或改用 4K。`);
    return error;
  }
  renderer.domElement.addEventListener('webglcontextlost', event => { event.preventDefault(); notify('显卡上下文丢失（通常是显存不足）。请导出 GLB 保存当前成果，然后刷新页面。', true); });
  async function exportTexture({ channel = selectedChannel, size = 4096, normalFormat = 'opengl' } = {}) {
    const usable = records.filter(r => r.uv);
    if (!usable.length) throw new Error('模型没有 UV。');
    checkBakeSize(renderer, size); ensureMemory(size, 'export');
    const isDirectX = channel === 'normal' && normalFormat === 'directx';
    const sourceSizes = [];
    for (let i = 0; i < usable.length; i++) {
      const record = usable[i], canvas = canvasOf(size);
      const composed = (channel === 'orm' || channel === 'unityMS' || channel === 'unityAO' || channel === 'roughness' || channel === 'metalness') ? record.ormCanvas : channel === 'emissive' ? record.emissiveCanvas : channel === 'color' ? record.colorCanvas : record.normalCanvas;
      const hasLayers = (channel === 'orm' || channel === 'unityMS' || channel === 'unityAO' || channel === 'roughness' || channel === 'metalness') ? !!record.ormCanvas : (channel === 'color' && record.shadeCanvas && shadeOptions.on) || layers.some(l => l.channel === channel && l.visible && l.entries.some(e => e.key === record.key));
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error(`浏览器无法创建 ${size}×${size} 画布（内存不足），请改用较低尺寸。`);
      if (composed && hasLayers) { ctx.drawImage(composed, 0, 0, size, size); sourceSizes.push(composed.width); } else { if (channel === 'orm' || channel === 'unityMS' || channel === 'unityAO' || channel === 'roughness' || channel === 'metalness') drawORMBase(record, canvas); else drawOriginal(record, channel, canvas); sourceSizes.push(null); }
      if (channel === 'unityMS' || channel === 'unityAO' || channel === 'roughness' || channel === 'metalness') {
        const im = ctx.getImageData(0, 0, size, size), d = im.data;
        for (let k = 0; k < d.length; k += 4) { const ao = d[k], rough = d[k + 1], metal = d[k + 2];
          if (channel === 'roughness' || channel === 'metalness') { const v = channel === 'roughness' ? rough : metal; d[k] = d[k + 1] = d[k + 2] = v; d[k + 3] = 255; continue; }
          if (channel === 'unityMS') { d[k] = d[k + 1] = d[k + 2] = metal; d[k + 3] = 255 - rough; } else { d[k] = d[k + 1] = d[k + 2] = ao; d[k + 3] = 255; } }
        ctx.putImageData(im, 0, 0);
      }
      if (uvDown) flipCanvas(canvas);
      if (channel === 'normal') {
        const im = ctx.getImageData(0, 0, size, size);
        const fixed = sanitizeTangentNormalPixels(im.data);
        if (isDirectX) flipNormalGreenPixels(im.data);
        if (fixed > 0 || isDirectX) ctx.putImageData(im, 0, 0);
      }
      const normalSuffix = isDirectX ? 'Normal-DirectX' : 'Normal-OpenGL';
      const saved = await saveCanvas(canvas, `${modelName}-${channel === 'roughness' ? 'Roughness' : channel === 'metalness' ? 'Metallic' : channel === 'emissive' ? 'Emissive' : channel === 'unityMS' ? 'MetallicSmoothness' : channel === 'unityAO' ? 'AO' : channel === 'orm' ? 'ORM' : channel === 'normal' ? normalSuffix : 'BaseColor'}-${usable.length > 1 ? `${i + 1}-` : ''}${size}.png`);
      canvas.width = canvas.height = 0;
      if (!saved) throw new Error(`${size}×${size} PNG 编码失败（通常是内存不足），请改用较低尺寸。`);
    }
    const smaller = sourceSizes.filter(v => v && v < size);
    const fmtHint = channel === 'normal' ? (isDirectX ? 'DirectX 法线（已翻转绿通道 · UE5 直用）' : 'OpenGL 法线（Blender / Unity 直用）') : `${size} × ${size} PNG`;
    notify(smaller.length ? `已导出 ${size}×${size} ${channel === 'normal' ? (isDirectX ? 'DirectX ' : 'OpenGL ') : ''}PNG；其中图层烘焙于 ${Math.max(...smaller)}×${Math.max(...smaller)}，导出时已放大，没有新增细节。` : `已导出 ${usable.length} 张 ${size} × ${size} ${fmtHint}。`, !!smaller.length);
    return { size, sourceSizes, normalFormat: channel === 'normal' ? (isDirectX ? 'directx' : 'opengl') : null };
  }
  async function exportGLB() {
    const mode = renderMode, savedCompare = compareOriginal;
    compareOriginal = false; setRender('MAT');
    try { const data = await new GLTFExporter().parseAsync(group, { binary: true, onlyVisible: false }); download(new Blob([data], { type: 'model/gltf-binary' }), `${modelName}-已贴图.glb`); notify('已导出包含颜色和法线贴图的 GLB。'); } finally { compareOriginal = savedCompare; setRender(mode); }
  }

  /** 将锁定的生成视角快照序列化为纯 JSON，供 IndexedDB 持久化存储。 */
  function serializeSnapshot(snapshot) {
    if (!snapshot?.camera) return null;
    const cam = snapshot.camera;
    return {
      isOrthographic: !!cam.isOrthographicCamera,
      position: cam.position.toArray(),
      quaternion: cam.quaternion.toArray(),
      fov: cam.fov ?? 36,
      aspect: snapshot.aspect ?? cam.aspect ?? 1,
      left: cam.left ?? -1,
      right: cam.right ?? 1,
      top: cam.top ?? 1,
      bottom: cam.bottom ?? -1,
      near: cam.near ?? 0.01,
      far: cam.far ?? 100,
      zoom: cam.zoom ?? 1,
      size: snapshot.size || 1536,
      edgeFeather: snapshot.edgeFeather || 0,
      cameraPose: snapshot.cameraPose || computeCameraPose(cam),
      guideShading: Boolean(snapshot.guideShading),
      stripTexture: Boolean(snapshot.stripTexture),
      tightOrtho: Boolean(snapshot.tightOrtho),
      clip: snapshot.clip ? { normal: snapshot.clip.normal.toArray(), constant: snapshot.clip.constant } : null,
      hiddenIdx: (snapshot.hidden || []).map(uuid => meshes.findIndex(m => m.uuid === uuid)).filter(i => i >= 0),
    };
  }

  /** 将持久化保存的快照 JSON 还原为绑定到当前模型实例的视角锁定对象。 */
  function deserializeSnapshot(raw) {
    if (!raw || !model) return null;
    const cam = raw.isOrthographic
      ? new THREE.OrthographicCamera(raw.left ?? -1, raw.right ?? 1, raw.top ?? 1, raw.bottom ?? -1, raw.near ?? 0.01, raw.far ?? 100)
      : new THREE.PerspectiveCamera(raw.fov ?? 36, raw.aspect ?? 1, raw.near ?? 0.01, raw.far ?? 100);
    cam.position.fromArray(raw.position || [0, 1.05, 3.7]);
    cam.quaternion.fromArray(raw.quaternion || [0, 0, 0, 1]);
    cam.zoom = raw.zoom ?? 1;
    cam.updateProjectionMatrix();
    cam.updateMatrixWorld(true);
    const clip = raw.clip ? new THREE.Plane(new THREE.Vector3(...raw.clip.normal), raw.clip.constant) : null;
    const hidden = (raw.hiddenIdx || []).map(idx => meshes[idx]?.uuid).filter(Boolean);
    return { camera: cam, aspect: raw.aspect ?? 1, modelId: model.uuid, size: raw.size || 1536, edgeFeather: raw.edgeFeather || 0, cameraPose: raw.cameraPose || computeCameraPose(cam), guideShading: Boolean(raw.guideShading), stripTexture: Boolean(raw.stripTexture), tightOrtho: Boolean(raw.tightOrtho), clip, hidden };
  }

  async function blobToCanvas(blob, width, height) {
    const url = URL.createObjectURL(blob);
    try {
      const img = await imageOf(url);
      const w = width || img.naturalWidth || 1024;
      const h = height || img.naturalHeight || 1024;
      const c = canvasOf(w);
      c.height = h;
      c.getContext('2d').drawImage(img, 0, 0, w, h);
      return c;
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  const blobToDataUrlInline = blob => new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error || new Error('读取缓存源图失败。'));
    reader.readAsDataURL(blob);
  });

  /** 导出当前 3D 场景、拼装部件、图层与材质状态的序列化视图，用于增量本地暂存。 */
  function getSessionData() {
    if (!model) return { model: null, layers: [] };
    const mainRoot = assemblyParts.find(p => p.isMain)?.root;
    const mainRotYDeg = mainRoot ? THREE.MathUtils.radToDeg(mainRoot.rotation.y) : 0;
    const parts = assemblyParts.map(p => ({
      id: p.id,
      name: p.name,
      isMain: !!p.isMain,
      fileName: p.fileName || null,
      sourceBlob: p.sourceBlob || null,
      mirroredFromId: p.mirroredFromId || null,
      scale: p.scale ?? 1,
      scaleZ: p.scaleZ ?? 1,
      trimBottom: p.trimBottom ?? 0,
      x: p.x ?? 0,
      y: p.y ?? 0,
      z: p.z ?? 0,
      rotX: p.rotX ?? 0,
      rotY: p.rotY ?? 0,
      rotZ: p.rotZ ?? 0,
    }));
    const meshStates = meshes.map(m => ({ visible: m.visible, locked: !!m.userData.paintLocked }));
    const auxRecords = records.map((r, recordIdx) => {
      if (!r.aoCanvas && !r.ormBase) return null;
      return { recordIdx, aoCanvas: r.aoCanvas || null, ormBase: r.ormBase || null };
    }).filter(Boolean);
    const shadeRecord = records.find(r => r.shadeCanvas);
    const sessionLayers = layers.map(l => ({
      id: l.id,
      name: l.name,
      channel: l.channel,
      visible: l.visible !== false,
      opacity: l.opacity ?? 1,
      blend: !!l.blend,
      normalGain: l.normalGain ?? 1,
      invertXY: !!l.invertXY,
      isSculptLayer: !!l.isSculptLayer,
      hasSource: !!l.hasSource,
      sourceUrl: l.sourceUrl || null,
      maskZoneSelection: Array.isArray(l.maskZoneSelection) ? [...l.maskZoneSelection] : null,
      entries: (l.entries || []).map(e => {
        const recordIdx = records.findIndex(r => r.key === e.key);
        if (recordIdx < 0 || !e.canvas || !e.canvas.width || !e.canvas.height) return null;
        return { recordIdx, width: e.canvas.width, height: e.canvas.height, canvas: e.canvas };
      }).filter(Boolean),
      maskEntries: (l.maskEntries || []).map(e => {
        const recordIdx = records.findIndex(r => r.key === e.key);
        if (recordIdx < 0 || !e.canvas || !e.canvas.width || !e.canvas.height) return null;
        return { recordIdx, width: e.canvas.width, height: e.canvas.height, canvas: e.canvas };
      }).filter(Boolean),
    }));
    return {
      model: {
        name: modelName,
        mainRotYDeg,
        parts,
        meshStates,
        cut: cut ? { ...cut } : null,
        camera: {
          isOrthographic: !!camera.isOrthographicCamera,
          position: camera.position.toArray(),
          target: controls.target.toArray(),
          zoom: camera.zoom ?? 1,
        },
        renderMode,
        emissiveStrength,
        normalStrength,
        shadeOptions: { ...shadeOptions },
        ormOptions: { ...ormOptions },
        shadeSize: shadeRecord?.shadeCanvas?.width || null,
        auxRecords,
      },
      layers: sessionLayers,
    };
  }

  /** 从本地快照元数据与 Blob 集合完整重建场景模型、部件、图层画布、切面与相机姿态。 */
  async function restoreSession(meta, blobsMap) {
    const modelMeta = meta?.model;
    if (!modelMeta?.blobKey) return false;
    const mainBlob = blobsMap?.get?.(modelMeta.blobKey);
    if (!mainBlob) return false;

    const mainFile = new File([mainBlob], modelMeta.fileName || `${modelMeta.name || 'model'}.glb`, { type: mainBlob.type || 'application/octet-stream' });
    const loaded = await loadFile(mainFile);
    if (!loaded) return false;

    if (Number.isFinite(modelMeta.mainRotYDeg) && assemblyParts[0]?.root) {
      assemblyParts[0].root.rotation.y = THREE.MathUtils.degToRad(modelMeta.mainRotYDeg);
      assemblyParts[0].root.updateMatrixWorld(true);
    }

    const partIdMap = new Map();
    const mainOldPart = (modelMeta.parts || []).find(p => p.isMain);
    if (mainOldPart && assemblyParts[0]) partIdMap.set(mainOldPart.id, assemblyParts[0].id);

    for (const p of (modelMeta.parts || []).filter(x => !x.isMain)) {
      let newId = null;
      if (p.mirroredFromId && partIdMap.has(p.mirroredFromId)) {
        newId = mirrorAssemblyPart(partIdMap.get(p.mirroredFromId));
      } else if (p.blobKey && blobsMap?.get?.(p.blobKey)) {
        const partBlob = blobsMap.get(p.blobKey);
        const partFile = new File([partBlob], p.fileName || `${p.name || 'part'}.glb`, { type: partBlob.type || 'application/octet-stream' });
        newId = await appendFile(partFile);
      }
      if (newId) {
        partIdMap.set(p.id, newId);
        setAssemblyTransform(newId, {
          scale: p.scale, scaleZ: p.scaleZ, trimBottom: p.trimBottom,
          x: p.x, y: p.y, z: p.z, rotX: p.rotX, rotY: p.rotY, rotZ: p.rotZ,
        });
      }
    }

    (modelMeta.meshStates || []).forEach((st, idx) => {
      if (!meshes[idx] || !st) return;
      meshes[idx].visible = st.visible !== false;
      meshes[idx].userData.paintLocked = !!st.locked;
    });

    if (modelMeta.shadeOptions) Object.assign(shadeOptions, modelMeta.shadeOptions);
    if (modelMeta.ormOptions) Object.assign(ormOptions, modelMeta.ormOptions);
    if (Number.isFinite(modelMeta.emissiveStrength)) emissiveStrength = modelMeta.emissiveStrength;
    if (Number.isFinite(modelMeta.normalStrength)) normalStrength = modelMeta.normalStrength;
    if (modelMeta.cut) {
      cut = {
        axis: ['x', 'y', 'z'].includes(modelMeta.cut.axis) ? modelMeta.cut.axis : 'x',
        keep: modelMeta.cut.keep < 0 ? -1 : 1,
        offset: Math.max(-.95, Math.min(.95, Number(modelMeta.cut.offset) || 0)),
      };
      applyClip();
    }

    for (const aux of modelMeta.auxBlobs || []) {
      const r = records[aux.recordIdx];
      if (!r) continue;
      if (aux.aoBlobKey && blobsMap?.get?.(aux.aoBlobKey)) {
        r.aoCanvas = await blobToCanvas(blobsMap.get(aux.aoBlobKey));
      }
      if (aux.ormBaseBlobKey && blobsMap?.get?.(aux.ormBaseBlobKey)) {
        r.ormBase = await blobToCanvas(blobsMap.get(aux.ormBaseBlobKey));
      }
    }

    if (modelMeta.shadeSize) {
      for (const r of records.filter(x => x.uv)) {
        const { curvature } = bakeVertexCurvature({ renderer, mesh: r.mesh, materialIndex: r.index, size: modelMeta.shadeSize });
        let ao = null;
        if (r.aoCanvas) {
          const a = canvasOf(modelMeta.shadeSize);
          a.getContext('2d').drawImage(r.aoCanvas, 0, 0, modelMeta.shadeSize, modelMeta.shadeSize);
          const d = a.getContext('2d').getImageData(0, 0, modelMeta.shadeSize, modelMeta.shadeSize).data;
          ao = new Uint8Array(modelMeta.shadeSize * modelMeta.shadeSize);
          for (let i = 0; i < ao.length; i++) ao[i] = d[i * 4];
          a.width = a.height = 0;
        }
        r.shadeData = { size: modelMeta.shadeSize, curvature, ao };
        r.shadeCanvas = buildShadeCanvas({ size: modelMeta.shadeSize, curvature, ao, cavity: shadeOptions.cavity, edge: shadeOptions.edge });
      }
    }

    const restoredLayers = [];
    for (const lm of meta?.layers || []) {
      const entries = [];
      for (const em of lm.entries || []) {
        const r = records[em.recordIdx];
        const blob = em.blobKey ? blobsMap?.get?.(em.blobKey) : null;
        if (!r || !blob) continue;
        const canvas = await blobToCanvas(blob, em.width, em.height);
        entries.push({ key: r.key, canvas });
      }
      if (!entries.length) continue;
      let sourceUrl = null;
      let thumb = null;
      if (lm.sourceBlobKey && blobsMap?.get?.(lm.sourceBlobKey)) {
        const srcBlob = blobsMap.get(lm.sourceBlobKey);
        sourceUrl = await blobToDataUrlInline(srcBlob);
        try { thumb = thumbnail(await imageOf(sourceUrl), 128); } catch { thumb = null; }
      }
      const maskEntries = [];
      for (const em of lm.maskEntries || []) {
        const r = records[em.recordIdx];
        const blob = em.blobKey ? blobsMap?.get?.(em.blobKey) : null;
        if (!r || !blob) continue;
        const canvas = await blobToCanvas(blob, em.width, em.height);
        maskEntries.push({ key: r.key, canvas });
      }
      restoredLayers.push({
        id: lm.id || crypto.randomUUID(),
        name: lm.name || '贴图图层',
        channel: lm.channel || 'color',
        visible: lm.visible !== false,
        opacity: lm.opacity ?? 1,
        blend: !!lm.blend,
        normalGain: lm.normalGain ?? 1,
        invertXY: !!lm.invertXY,
        isSculptLayer: !!lm.isSculptLayer,
        thumbnail: thumb || composeEntriesPreview(entries, 128),
        hasSource: !!sourceUrl,
        sourceUrl,
        maskZoneSelection: Array.isArray(lm.maskZoneSelection) ? [...lm.maskZoneSelection] : null,
        maskEntries: maskEntries.length ? maskEntries : null,
        entries,
      });
    }
    layers = restoredLayers;
    history.length = 0;
    redoStack = [];
    recompose({ forceORM: true });

    if (modelMeta.renderMode) setRender(modelMeta.renderMode);
    rebuildWireframeOverlay();
    if (modelMeta.camera) {
      const cs = modelMeta.camera;
      setProjection(cs.isOrthographic ? 'Orthographic' : 'Perspective');
      if (Array.isArray(cs.position)) camera.position.fromArray(cs.position);
      if (Array.isArray(cs.target)) controls.target.fromArray(cs.target);
      if (Number.isFinite(cs.zoom)) camera.zoom = cs.zoom;
      camera.updateProjectionMatrix();
      camera.lookAt(controls.target);
      controls.update();
    }
    emit();
    return true;
  }

  /** 清空当前场景中的所有模型、部件、图层与切面，恢复干净空白工作区。 */
  function clearModel() {
    unlockView();
    disposeModel();
    model = null;
    pending = null;
    modelName = '未导入模型';
    cut = null;
    activePlane = null;
    zones = null;
    assemblyParts = [];
    group.rotation.set(0, 0, 0);
    compareOriginal = false;
    wireframeOverlay = false;
    wireOverlayGroup.visible = false;
    fitView();
    emit();
  }

  // Start empty: the artist imports their own model.
  let ready = Promise.resolve();
  renderer.setAnimationLoop(() => {
    // 页面隐藏在后台或忙于离线烘焙时跳过无意义的 WebGL 空转
    if (busy || document.hidden) return;
    syncWireframeOverlay();
    if (viewLock) { renderer.render(scene, framedCamera(viewLock.camera)); return; }
    controls.update(); renderer.render(scene, camera);
  });
  /** 读取主模型原始文件 Blob 与当前在工作台中校准的绕 Y 轴偏航角（度），供 MetaHuman 拓扑转换复用。 */
  function getMainModelSource() {
    const main = assemblyParts.find(p => p.isMain);
    if (!main) return null;
    const yawDeg = main.root ? Math.round(THREE.MathUtils.radToDeg(main.root.rotation.y) * 100) / 100 : 0;
    return {
      fileName: main.fileName || `${main.name || 'model'}.glb`,
      sourceBlob: main.sourceBlob || null,
      yawDeg,
    };
  }

  return { ready, loadFile, appendFile, clearModel, getAssemblyParts, getMainModelSource, setAssemblyTransform, snapAssemblyToTop, snapAssemblyToSocket, mirrorAssemblyPart, removeAssemblyPart, setTexture, project, applyUV, applyMetaHumanRepairMaps, generateNormal, setRender, setProjection, getProjection: () => (camera === orthographic ? 'Orthographic' : 'Perspective'), capture, captureForGeneration, getLayers, getLayerPreview, setLayer, deleteLayer, undo, redo, exportTexture, exportGLB, fitView, focusVisible,
    getSessionData, restoreSession, serializeSnapshot, deserializeSnapshot,
    getModelShape: () => { if (!model) return null; const b = new THREE.Box3().setFromObject(group), sz = b.getSize(new THREE.Vector3());
      const tall = sz.y > Math.min(sz.x, sz.z) * 1.4 && sz.y >= Math.max(sz.x, sz.z) * 1.05;
      // 兼容 A-pose 展臂与 X/Z 双轴朝向：在膝盖高度切片检测双腿间隙。
      let gap = false; if (tall) { const y = b.min.y + sz.y * .25, xs = [], zs = [];
        for (const m of meshes) { const pos = m.geometry.attributes.position, v = new THREE.Vector3(); for (let i = 0; i < pos.count; i += 7) { v.fromBufferAttribute(pos, i).applyMatrix4(m.matrixWorld); if (Math.abs(v.y - y) < sz.y * .025) { xs.push(v.x); zs.push(v.z); } } }
        const hasGap = (arr, min, max) => { if (arr.length <= 20) return false; const c = (min + max) / 2, w = (max - min) * .04; return !arr.some(v => Math.abs(v - c) < w) && arr.some(v => v < c) && arr.some(v => v > c); };
        gap = hasGap(xs, b.min.x, b.max.x) || hasGap(zs, b.min.z, b.max.z);
      }
      return { humanoid: tall && gap }; },
    getUVConvention: () => uvDown ? 'gltf' : 'opengl', transferHires, smoothNormals, bakeAOMap, computeZones, getZones, setZone, highlightZone, uvMatchScore, bakeShapeShade, setShadeOptions, getUvSources, applyUvRefine, paintORM, undoORMPaint, clearORMPaint, paintNormal, clearNormalPaint, paintLayerMask, fillLayerMask, invertLayerMask, undoLayerMask, applyZonesToLayerMask, getLayerMaskUvContext, applyUvIslandToLayerMask, paintLayerMask2D, reprojectNormalLayer, rebuildUvNormalLayer, getNormalRecipeSources: id => { const r = layers.find(x => x.id === id)?.normalRecipe; return r ? { sourceUrl: r.sourceUrl || null, maskUrl: r.maskUrl || null } : null; }, setOrbit, getRenderMode: () => renderMode, setCompareOriginal, isCompareOriginal: () => compareOriginal, setWireframeOverlay, isWireframeOverlay: () => wireframeOverlay, rotateModelY, setCurrentAsFront, overlayMicroNormal, hasShade: () => records.some(r => r.shadeCanvas), setORMOptions, getORMOptions: () => ({ ...ormOptions }),
    lockView, unlockView, isViewLocked: () => !!viewLock, setCut, getCut: () => cut && { ...cut }, getParts, setPartVisible, setPartLocked, soloPart, showAllParts, captureFaces, viewFrom, projectViews, faces: Object.keys(FACES), getFrameRect, memoryEstimate,
    getGpuLimits: () => gpuLimits(renderer),
    getCompositeSizes: () => records.map(r => ({ key: r.key, color: r.colorCanvas?.width || null, normal: r.normalCanvas?.width || null })),
    zoom: factor => { assertUnlocked(); if (camera.isOrthographicCamera) { camera.zoom /= factor; camera.updateProjectionMatrix(); } else camera.position.sub(controls.target).multiplyScalar(factor).add(controls.target); },
    // Viewport lighting: rotate the key light to inspect normal detail, or switch it all off to see pure colour.
    setLight: ({ angle, height, intensity, unlit } = {}) => {
      if (angle != null || height != null) { const a = THREE.MathUtils.degToRad(angle ?? lightState.angle), h = height ?? lightState.height; lightState.angle = angle ?? lightState.angle; lightState.height = h;
        key.position.set(Math.sin(a) * 5, 1 + h * 5, Math.cos(a) * 5); }
      if (intensity != null) { lightState.intensity = intensity; key.intensity = 2.2 * intensity; fill.intensity = .8 * intensity; hemi.intensity = .6 * intensity; scene.environmentIntensity = .9 * intensity; }
      if (unlit != null) { lightState.unlit = unlit; renderer.toneMapping = unlit ? THREE.NoToneMapping : THREE.ACESFilmicToneMapping; setRender(unlit ? 'FLA' : (renderMode === 'FLA' ? 'MAT' : renderMode)); }
      syncTearlineLightUniforms();
      return { ...lightState };
    },
    setEnv: type => { key.color.set(type === 'warm' ? 0xffba7a : type === 'cool' ? 0xb6d8ff : 0xffeee2); fill.color.set(type === 'warm' ? 0xaa8899 : 0x9dbdff); syncTearlineLightUniforms(); },
    setEmissiveStrength: value => { emissiveStrength = value; records.forEach(r => { if (r.material.emissiveMap === r.emissiveTexture && r.emissiveTexture) r.material.emissiveIntensity = value; }); },
    hasEmissive: () => layers.some(l => l.channel === 'emissive' && l.visible),
    setNormalStrength: value => { normalStrength = value; records.forEach(r => r.material.normalScale?.set(value, r.mesh.userData.flipNormalScaleY ? -value : value)); setRender(renderMode); },
    setEyeAoRampParams: (patch = {}) => {
      let updated = 0;
      records.forEach(r => {
        if (r.material?.userData?.isEyeAoRamp) { updateEyeAoRampUniforms(r.material, patch); updated++; }
        if (r.original?.userData?.isEyeAoRamp) updateEyeAoRampUniforms(r.original, patch);
      });
      return updated;
    },
    getModelInfo: () => {
      const triOf = m => Math.round((m.geometry.index?.count ?? m.geometry.attributes.position?.count ?? 0) / 3);
      const vertOf = m => m.geometry.attributes.position?.count || 0;
      const visible = meshes.filter(m => m.visible);
      return {
        name: modelName,
        meshes: meshes.length,
        visibleMeshes: visible.length,
        faces: meshes.reduce((n, m) => n + triOf(m), 0),
        visibleFaces: visible.reduce((n, m) => n + triOf(m), 0),
        vertices: meshes.reduce((n, m) => n + vertOf(m), 0),
        visibleVertices: visible.reduce((n, m) => n + vertOf(m), 0),
        uv: records.every(r => r.uv),
      };
    },
    getPending: () => pending,
    getDebug: () => ({ renderer, camera, controls, meshes, records, layers }),
  };
}
