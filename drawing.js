'use strict';

// Pointer previews are in screen coordinates. Committed paths use normalized
// coordinates with stroke widths relative to the drawing's board width.
let eraseContext;

function arrowSilhouette([start, tip, upper, , lower]) {
  const dx = tip[0] - start[0];
  const dy = tip[1] - start[1];
  const length = Math.hypot(dx, dy) || 1;
  const halfWidth = Math.hypot(upper[0] - lower[0], upper[1] - lower[1]) * 0.3;
  const nx = -dy / length * halfWidth;
  const ny = dx / length * halfWidth;
  const base = [(upper[0] + lower[0]) / 2, (upper[1] + lower[1]) / 2];
  return [[start[0] + nx, start[1] + ny], [base[0] + nx, base[1] + ny], upper, tip, lower,
    [base[0] - nx, base[1] - ny], [start[0] - nx, start[1] - ny]];
}

function drawPath(context, points, { stroke, width, fill, outline, shape, cornerRadius }) {
  if (shape === 'arrow' && fill && points.length === 5) points = arrowSilhouette(points);
  const path = new Path2D();
  if (shape === 'rectangle' && cornerRadius > 0 && points.length === 5) {
    const [start, , opposite] = points;
    path.roundRect(Math.min(start[0], opposite[0]), Math.min(start[1], opposite[1]),
      Math.abs(opposite[0] - start[0]), Math.abs(opposite[1] - start[1]), cornerRadius);
  } else {
    path.moveTo(points[0][0], points[0][1]);
    for (const [x, y] of points.slice(1)) path.lineTo(x, y);
    if (points.length === 1) path.lineTo(points[0][0] + 0.01, points[0][1]);
    if (shape !== 'line' && (fill || ['rectangle', 'ellipse', 'diamond', 'triangle'].includes(shape))) path.closePath();
  }
  if (fill) {
    context.fillStyle = fill;
    context.fill(path);
  }
  if (outline === false) return path;
  context.strokeStyle = stroke;
  context.lineWidth = width;
  context.lineCap = 'round';
  context.lineJoin = 'round';
  context.stroke(path);
  return path;
}

function legacyShape(points) {
  if (!points || ![5, 97].includes(points.length)) return null;
  const same = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]) < 0.000001;
  if (points.length === 97 && same(points[0], points[96]) &&
      Math.abs(points[0][1] - points[48][1]) < 0.000001 && Math.abs(points[24][0] - points[72][0]) < 0.000001) return 'ellipse';
  if (points.length === 5) {
    const [a, b, c, d, e] = points;
    if (same(a, e) && a[1] === b[1] && b[0] === c[0] && c[1] === d[1] && d[0] === a[0]) return 'rectangle';
    if (same(b, d) && !same(a, b) && !same(c, e)) return 'arrow';
  }
  return null;
}

function paintDrawing(item) {
  const canvas = item.media;
  canvas.style.opacity = item.opacity ?? 1;
  const width = Math.max(1, Math.min(3072, Math.ceil(item.width * 2)));
  const height = Math.max(1, Math.min(3072, Math.ceil(item.height * 2)));
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  const context = canvas.getContext('2d');
  context.resetTransform();
  context.clearRect(0, 0, width, height);
  context.scale(width / item.width, height / item.height);
  item.drawingPath = drawPath(context, item.points.map(([x, y]) => [x * item.width, y * item.height]), {
    stroke: item.stroke, width: item.lineWidth * item.width, fill: item.fill, outline: item.outline, shape: item.shape,
    cornerRadius: item.cornerRadius,
  });
  renderShapeLabel(item);
}

function startDrawing(point) {
  const ratio = window.devicePixelRatio;
  const marker = tool === 'marker';
  const opacity = marker ? 0.38 : 1;
  const style = tool === 'shape' ? { ...shapeStyle, shape } : {
    stroke: inkColors[tool], width: inkWidths[tool], shape: null,
  };
  if (style.shape === 'line') Object.assign(style, { fill: null, outline: true });
  inkPreview.width = Math.max(1, Math.round(board.clientWidth * ratio));
  inkPreview.height = Math.max(1, Math.round(board.clientHeight * ratio));
  inkPreview.style.opacity = opacity;
  inkPreview.hidden = false;
  const context = inkPreview.getContext('2d');
  context.scale(ratio, ratio);
  const points = [[point.x, point.y]];
  if (tool !== 'shape') drawPath(context, points, { ...style, width: style.width * view.scale });
  return { context, points, opacity, style };
}

function shapePoints(kind, start, end) {
  if (kind === 'ellipse') {
    const rx = (end.x - start.x) / 2;
    const ry = (end.y - start.y) / 2;
    return Array.from({ length: 97 }, (_, step) => {
      const angle = step * Math.PI / 48;
      return [start.x + rx + rx * Math.cos(angle), start.y + ry + ry * Math.sin(angle)];
    });
  }
  if (kind === 'arrow') {
    const dx = end.x - start.x;
    const dy = end.y - start.y;
    const length = Math.min(19, Math.hypot(dx, dy) * 0.4);
    const angle = Math.atan2(dy, dx);
    const wing = offset => [end.x - length * Math.cos(angle + offset), end.y - length * Math.sin(angle + offset)];
    return [[start.x, start.y], [end.x, end.y], wing(-0.55), [end.x, end.y], wing(0.55)];
  }
  if (kind === 'line') return [[start.x, start.y], [end.x, end.y]];
  if (kind === 'diamond' || kind === 'triangle') {
    const left = Math.min(start.x, end.x), right = Math.max(start.x, end.x);
    const top = Math.min(start.y, end.y), bottom = Math.max(start.y, end.y);
    const midX = (left + right) / 2, midY = (top + bottom) / 2;
    return kind === 'diamond' ? [[midX, top], [right, midY], [midX, bottom], [left, midY], [midX, top]] :
      [[midX, top], [right, bottom], [left, bottom], [midX, top]];
  }
  return [[start.x, start.y], [end.x, start.y], [end.x, end.y], [start.x, end.y], [start.x, start.y]];
}

function drawingGeometry(points, { width, fill, outline, shape, cornerRadius }) {
  const visiblePoints = shape === 'arrow' && fill && points.length === 5 ? arrowSilhouette(points) : points;
  const bounds = boundsOf(visiblePoints.map(([x, y]) => ({ x, y, width: 0, height: 0 })));
  const padding = Math.ceil(width / 2) + 2;
  const x = bounds.left - padding;
  const y = bounds.top - padding;
  const boxWidth = bounds.right - bounds.left + padding * 2;
  const boxHeight = bounds.bottom - bounds.top + padding * 2;
  return { x, y, width: boxWidth, height: boxHeight, lineWidth: width / boxWidth, shape, fill, outline,
    cornerRadius: shape === 'rectangle' && Number.isFinite(cornerRadius) ? clamp(cornerRadius, 0, 4096) : undefined,
    points: points.map(([px, py]) => [(px - x) / boxWidth, (py - y) / boxHeight]),
  };
}

function finishDrawing(points, { style, opacity }) {
  const before = historyState();
  const projected = points.map(([x, y]) => {
    const point = worldPoint({ x, y });
    return [point.x, point.y];
  });
  const item = addItem({
    type: 'drawing', name: 'Drawing', stroke: style.stroke, opacity, ...drawingGeometry(projected, style),
  });
  organization.assignPosition(item);
  if (style.shape) {
    setTool('select');
    setSelection([item]);
  }
  changed(before);
}

function eraseBetween(start, end) {
  const a = worldPoint(start);
  const b = worldPoint(end);
  const radius = 8 / view.scale;
  const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / radius));
  const ctx = eraseContext ??= document.createElement('canvas').getContext('2d');
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (let index = items.length - 1; index >= 0; index--) {
    const item = items[index];
    if (item.node.hidden || !item.drawingPath || Math.max(a.x, b.x) < item.x - radius || Math.min(a.x, b.x) > item.x + item.width + radius ||
        Math.max(a.y, b.y) < item.y - radius || Math.min(a.y, b.y) > item.y + item.height + radius) continue;
    ctx.lineWidth = item.lineWidth * item.width + radius * 2;
    for (let step = 0; step <= steps; step++) {
      const x = a.x + (b.x - a.x) * step / steps - item.x;
      const y = a.y + (b.y - a.y) * step / steps - item.y;
      if ((item.fill && ctx.isPointInPath(item.drawingPath, x, y)) ||
          (item.outline !== false && ctx.isPointInStroke(item.drawingPath, x, y))) {
        removeReference(item);
        items.splice(index, 1);
        gesture.erased = true;
        break;
      }
    }
  }
  gesture.lastPoint = end;
}
