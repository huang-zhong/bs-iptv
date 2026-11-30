const RAD = Math.PI / 180

// 正射投影：把 (lon,lat) 投到以 (lon0,lat0) 为中心的可见半球上
export function project(lon, lat, lon0, lat0, r) {
  const dLon = (lon - lon0) * RAD
  const fLat = lat * RAD
  const fLat0 = lat0 * RAD
  const cosC =
    Math.sin(fLat0) * Math.sin(fLat) +
    Math.cos(fLat0) * Math.cos(fLat) * Math.cos(dLon)
  return {
    x: r * Math.cos(fLat) * Math.sin(dLon),
    y: -r * (Math.cos(fLat0) * Math.sin(fLat) - Math.sin(fLat0) * Math.cos(fLat) * Math.cos(dLon)),
    visible: cosC > 0.001
  }
}

// 由经度自转速率 + 拖拽反推中心点
export function clampLat(lat) {
  return Math.max(-85, Math.min(85, lat))
}

// 正射投影的逆变换：屏幕上的偏移量还原回 (lon, lat)，落到球外返回 null
export function unproject(dx, dy, lon0, lat0, r) {
  const yu = -dy // 画布 y 向下，投影里 y 向上
  const rho = Math.hypot(dx, yu)
  if (rho > r) return null
  if (rho < 1e-6) return { lon: lon0, lat: lat0 }
  const sC = rho / r
  const cC = Math.sqrt(1 - sC * sC)
  const f0 = lat0 * RAD
  const lat = Math.asin(cC * Math.sin(f0) + (yu * sC * Math.cos(f0)) / rho) / RAD
  const dLon = Math.atan2(dx * sC, rho * Math.cos(f0) * cC - yu * Math.sin(f0) * sC) / RAD
  return { lat, lon: (((lon0 + dLon) % 360 + 540) % 360) - 180 }
}

// 射线法：经纬度点是否落在某个环内（画数据里洞已被丢掉，多边形取「任意外环命中」）
export function pointInRing(ring, lon, lat) {
  let inside = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i]
    const [xj, yj] = ring[j]
    if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside
  }
  return inside
}

export function ringArea(ring) {
  let a = 0
  for (let i = 0, n = ring.length; i < n; i++) {
    const [x1, y1] = ring[i]
    const [x2, y2] = ring[(i + 1) % n]
    a += x1 * y2 - x2 * y1
  }
  return Math.abs(a) / 2
}

export function shortestDelta(from, to) {
  let d = (to - from) % 360
  if (d > 180) d -= 360
  if (d < -180) d += 360
  return d
}

export function easeInOut(t) {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2
}

// 把 GeoJSON 环投影成屏幕坐标序列，遇到背面就断开
export function projectRing(ring, lon0, lat0, r, cx, cy) {
  const subs = []
  let cur = null
  for (const [lon, lat] of ring) {
    const p = project(lon, lat, lon0, lat0, r)
    if (!p.visible) {
      if (cur && cur.length > 1) subs.push(cur)
      cur = null
      continue
    }
    if (!cur) cur = []
    cur.push(cx + p.x, cy + p.y)
  }
  if (cur && cur.length > 1) subs.push(cur)
  return subs
}

export function tracePath(ctx, subs, close) {
  ctx.beginPath()
  for (const flat of subs) {
    ctx.moveTo(flat[0], flat[1])
    for (let i = 2; i < flat.length; i += 2) ctx.lineTo(flat[i], flat[i + 1])
    if (close && flat.length >= 8) ctx.closePath()
  }
}
