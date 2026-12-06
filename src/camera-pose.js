/**
 * 相机相对模型朝向解算与多视角参考图路由工具（纯数学计算，不依赖 WebGL）。
 */

const normalizeZero = n => (Object.is(n, -0) ? 0 : n);

/**
 * 由指向相机的世界单位方向向量 [vx, vy, vz]（对应模型正面 +Z、上方 +Y），
 * 计算水平偏航角 yawDeg、垂直俯仰角 pitchDeg、最近预设方位 nearestView 及是否处于非正轴斜角。
 * @param {number[]|{x:number,y:number,z:number}} viewDir 指向相机的方向向量
 * @param {{ isOrthographic?: boolean }} [options]
 */
export function computeCameraPoseFromDirection(viewDir, { isOrthographic = false } = {}) {
  const rawX = Array.isArray(viewDir) ? Number(viewDir[0]) : Number(viewDir?.x);
  const rawY = Array.isArray(viewDir) ? Number(viewDir[1]) : Number(viewDir?.y);
  const rawZ = Array.isArray(viewDir) ? Number(viewDir[2]) : Number(viewDir?.z);

  const valid = Number.isFinite(rawX) && Number.isFinite(rawY) && Number.isFinite(rawZ);
  const len = valid ? Math.hypot(rawX, rawY, rawZ) : 0;
  const vx = len > 1e-6 ? rawX / len : 0;
  const vy = len > 1e-6 ? rawY / len : 0;
  const vz = len > 1e-6 ? rawZ / len : 1;

  const yawDeg = normalizeZero(Math.round((Math.atan2(vx, vz) * 180) / Math.PI));
  const clampedY = Math.max(-1, Math.min(1, vy));
  const pitchDeg = normalizeZero(Math.round((Math.asin(clampedY) * 180) / Math.PI));

  let nearestView = 'front';
  if (pitchDeg >= 55) {
    nearestView = 'top';
  } else if (pitchDeg <= -55) {
    nearestView = 'bottom';
  } else {
    const absYaw = Math.abs(yawDeg);
    if (absYaw <= 22.5) nearestView = 'front';
    else if (absYaw <= 67.5) nearestView = yawDeg > 0 ? 'front_right' : 'front_left';
    else if (absYaw <= 112.5) nearestView = yawDeg > 0 ? 'right' : 'left';
    else if (absYaw <= 157.5) nearestView = yawDeg > 0 ? 'back_right' : 'back_left';
    else nearestView = 'back';
  }

  return {
    yawDeg,
    pitchDeg,
    nearestView,
    isOffAxis: Math.abs(yawDeg) >= 12 || Math.abs(pitchDeg) >= 10,
    isOrthographic: Boolean(isOrthographic),
  };
}

/**
 * 将相机姿态对象转化为无左右歧义、简洁高信噪比的英文视角描述短句（实测最优配方，不诱导远侧五官回转）。
 */
export function describeCameraPose(pose) {
  if (!pose || !pose.isOffAxis) return '';
  const yawDeg = Number(pose.yawDeg) || 0;
  const pitchDeg = Number(pose.pitchDeg) || 0;
  const yawAbs = Math.abs(Math.round(yawDeg));
  const pitchAbs = Math.abs(Math.round(pitchDeg));

  const details = [];
  if (yawAbs >= 10) {
    if (yawAbs >= 158) {
      details.push(`facing away toward the back (${yawAbs}° from front)`);
    } else if (yawDeg > 0) {
      details.push(`facing toward the LEFT of the frame (camera at +${yawAbs}°)`);
    } else {
      details.push(`facing toward the RIGHT of the frame (camera at -${yawAbs}°)`);
    }
  }
  if (pitchAbs >= 10) {
    details.push(pitchDeg > 0 ? `viewed ${pitchAbs}° from above` : `viewed ${pitchAbs}° from below`);
  }
  const primaryDeg = yawAbs >= 10 ? yawAbs : pitchAbs;
  return `${primaryDeg}° off-axis (${details.join(', ')})`;
}

/**
 * 根据「主看此图 / 仅看此图」模式与当前相机/六面方位，智能决定优先主参考顺序（下标 0 为 Image 2）。
 */
export function selectReferencesForView(references = [], { activeRefId = null, refOnlyActive = false, view = '' } = {}) {
  const all = Array.isArray(references) ? references.filter(Boolean) : [];
  if (!all.length) return [];
  const active = all.find(r => r.id === activeRefId) || all[0];
  if (refOnlyActive) return [active];

  if (view) {
    const exact = all.find(r => r.role === view);
    if (exact) return [exact, ...all.filter(r => r !== exact)];

    // 当目标为侧面视角而只有对侧侧视图时，优先选择侧视图而非正视图（防止正脸参考把侧脸掰正）
    if (view === 'left' || view === 'right') {
      const oppSide = all.find(r => r.role === (view === 'left' ? 'right' : 'left'));
      if (oppSide) return [oppSide, ...all.filter(r => r !== oppSide)];
    }

    // 当目标为斜后视角而缺少精确图时，按 back > 邻接侧视图 > 其它顺序回退，避免优先正脸
    if (view === 'back_left' || view === 'back_right') {
      const sideRole = view.endsWith('left') ? 'left' : 'right';
      const backRef = all.find(r => r.role === 'back') || all.find(r => r.role === sideRole);
      if (backRef) return [backRef, ...all.filter(r => r !== backRef)];
    }
  }

  return [active, ...all.filter(r => r !== active)];
}

/**
 * 细长件 / 武器 4K 精修相机阵预设（源于唐刀与刀鞘 4K 内容配准方案：分段 + 斜 45° 防拉丝 + 2x 特写防像素浪费）。
 */
export const SLENDER_SEGMENT_PRESETS = {
  bladeFull: {
    id: 'bladeFull',
    label: '细长器物全段斜 45° 环绕 (8 视角)',
    power: 8,
    views: [
      { id: 'front', yawDeg: 0, pitchDeg: 0, zoom: 1.0 },
      { id: 'front_right', yawDeg: 45, pitchDeg: 0, zoom: 1.0 },
      { id: 'right', yawDeg: 90, pitchDeg: 0, zoom: 1.0 },
      { id: 'back_right', yawDeg: 135, pitchDeg: 0, zoom: 1.0 },
      { id: 'back', yawDeg: 180, pitchDeg: 0, zoom: 1.0 },
      { id: 'back_left', yawDeg: -135, pitchDeg: 0, zoom: 1.0 },
      { id: 'left', yawDeg: -90, pitchDeg: 0, zoom: 1.0 },
      { id: 'front_left', yawDeg: -45, pitchDeg: 0, zoom: 1.0 },
    ],
  },
  hiltAndChapeCloseup: {
    id: 'hiltAndChapeCloseup',
    label: '首尾雕件 2x 分段特写 (6 视角)',
    power: 8,
    views: [
      { id: 'head_front', yawDeg: 0, pitchDeg: 12, zoom: 2.0, offsetY: 0.34 },
      { id: 'head_diag_r', yawDeg: 45, pitchDeg: 10, zoom: 2.0, offsetY: 0.34 },
      { id: 'head_diag_l', yawDeg: -45, pitchDeg: 10, zoom: 2.0, offsetY: 0.34 },
      { id: 'mid_front', yawDeg: 0, pitchDeg: 0, zoom: 1.6, offsetY: 0.0 },
      { id: 'tail_front', yawDeg: 0, pitchDeg: -10, zoom: 2.0, offsetY: -0.34 },
      { id: 'tail_back', yawDeg: 180, pitchDeg: -8, zoom: 2.0, offsetY: -0.34 },
    ],
  },
};
