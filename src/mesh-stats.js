/**
 * 格式化当前 3D 模型或可见部件的三角面数、顶点数与网格计数。
 * @param {object} info scene.getModelInfo() 返回的模型几何统计对象
 * @returns {string} 格式化后的统计摘要；无有效网格或未加载模型时返回空字符串
 */
export function formatMeshStats(info) {
  if (!info || !(info.faces > 0)) return '';
  const fmt = n => Math.round(Number(n) || 0).toLocaleString('en-US');
  const totalMeshes = Number(info.meshes) || 1;
  const visibleMeshes = info.visibleMeshes ?? totalMeshes;
  const hasHidden = totalMeshes > 1 && visibleMeshes < totalMeshes;
  const faces = hasHidden ? (info.visibleFaces ?? info.faces) : info.faces;
  const verts = hasHidden ? (info.visibleVertices ?? info.vertices ?? 0) : (info.vertices ?? 0);
  const parts = [`三角面 ${fmt(faces)}`];
  if (verts > 0) parts.push(`顶点 ${fmt(verts)}`);
  parts.push(hasHidden ? `网格 ${visibleMeshes}/${totalMeshes}` : `${totalMeshes} 网格`);
  return parts.join(' · ');
}
