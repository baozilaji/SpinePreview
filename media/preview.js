(() => {
  'use strict';

  const vscode = acquireVsCodeApi();
  const $ = (id) => document.getElementById(id);

  const els = {
    animationSelect: $('animationSelect'),
    skinSelect: $('skinSelect'),
    playBtn: $('playBtn'),
    stopBtn: $('stopBtn'),
    loopChk: $('loopChk'),
    speedSelect: $('speedSelect'),
    timeline: $('timeline'),
    timeLabel: $('timeLabel'),
    durationLabel: $('durationLabel'),
    bonesChk: $('bonesChk'),
    slotsChk: $('slotsChk'),
    meshChk: $('meshChk'),
    gridChk: $('gridChk'),
    zoomInBtn: $('zoomInBtn'),
    zoomOutBtn: $('zoomOutBtn'),
    zoomResetBtn: $('zoomResetBtn'),
    toggleSidebarBtn: $('toggleSidebarBtn'),
    sidebar: $('sidebar'),
    tree: $('tree'),
    notice: $('notice'),
    canvas: $('canvas'),
    stage: $('stage'),
    emptyHint: $('emptyHint'),
    statusInfo: $('statusInfo'),
  };
  const ctx = els.canvas.getContext('2d');

  const ACCENT = getComputedStyle(document.documentElement)
    .getPropertyValue('--vscode-focusBorder').trim() || '#007fd4';

  const state = {
    bundle: null,
    data: null,
    atlas: null,
    skins: [],
    skinName: 'default',
    animName: '',
    anim: null,
    duration: 0,
    time: 0,
    playing: false,
    loop: true,
    speed: 1,
    zoom: 1,
    panX: 0,
    panY: 0,
    bones: [],
    boneMap: new Map(),
    slots: [],
    slotMap: new Map(),
    drawOrder: [],
    deformMap: new Map(),
    selectedBone: null,
    showBones: false,
    showSlots: false,
    showMesh: false,
    showGrid: true,
    curveAbsolute: false,
    textures: new Map(),
    regionCache: new Map(),
    lastTs: 0,
    fitted: false,
    dpr: 1,
    width: 0,
    height: 0,
  };

  // ---------------------------------------------------------------------------
  // 数学与工具
  // ---------------------------------------------------------------------------
  const deg = (d) => (d * Math.PI) / 180;
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const num = (v, d = 0) => (typeof v === 'number' && !Number.isNaN(v) ? v : d);

  function hexToRgba(hex, fallback = 'rgba(255,255,255,1)') {
    if (!hex) return fallback;
    const s = String(hex).replace(/^#/, '');
    if (s.length !== 6 && s.length !== 8) return fallback;
    const r = parseInt(s.slice(0, 2), 16);
    const g = parseInt(s.slice(2, 4), 16);
    const b = parseInt(s.slice(4, 6), 16);
    const a = s.length === 8 ? parseInt(s.slice(6, 8), 16) / 255 : 1;
    if ([r, g, b, a].some(Number.isNaN)) return fallback;
    return `rgba(${r},${g},${b},${a.toFixed(3)})`;
  }

  function parseColorChannels(hex) {
    const s = String(hex || '').replace(/^#/, '');
    if (s.length !== 6 && s.length !== 8) return null;
    const ch = [
      parseInt(s.slice(0, 2), 16) / 255,
      parseInt(s.slice(2, 4), 16) / 255,
      parseInt(s.slice(4, 6), 16) / 255,
      s.length === 8 ? parseInt(s.slice(6, 8), 16) / 255 : 1,
    ];
    return ch.some((v) => Number.isNaN(v)) ? null : ch;
  }

  function formatColorChannels(ch) {
    const h = (v) => Math.round(Math.min(1, Math.max(0, v)) * 255)
      .toString(16).padStart(2, '0');
    return `${h(ch[0])}${h(ch[1])}${h(ch[2])}${h(ch[3])}`;
  }

  function cubicBezierY(curve, alpha) {
    const [x1, y1, x2, y2] = curve;
    const sampleX = (t) => 3 * (1 - t) * (1 - t) * t * x1 + 3 * (1 - t) * t * t * x2 + t * t * t;
    const sampleY = (t) => 3 * (1 - t) * (1 - t) * t * y1 + 3 * (1 - t) * t * t * y2 + t * t * t;
    let lo = 0, hi = 1, t = alpha;
    for (let i = 0; i < 14; i++) {
      t = (lo + hi) / 2;
      if (sampleX(t) < alpha) lo = t;
      else hi = t;
    }
    return sampleY(t);
  }

  /** Spine 4.x 曲线控制点为绝对坐标：x 是秒、y 是实际属性值 */
  function sampleBezierAbsolute(t0, v0, cx1, cy1, cx2, cy2, t1, v1, time) {
    const sampleX = (u) => {
      const m = 1 - u;
      return m * m * m * t0 + 3 * m * m * u * cx1 + 3 * m * u * u * cx2 + u * u * u * t1;
    };
    let lo = 0, hi = 1, u = 0.5;
    for (let i = 0; i < 16; i++) {
      u = (lo + hi) / 2;
      if (sampleX(u) < time) lo = u;
      else hi = u;
    }
    const m = 1 - u;
    return m * m * m * v0 + 3 * m * m * u * cy1 + 3 * m * u * u * cy2 + u * u * u * v1;
  }

  function frameValue(frame, defaults = {}) {
    const f = frame || {};
    const v = f.value !== undefined ? f.value : f.angle;
    if (v !== undefined || 'value' in defaults) {
      return { value: num(v, num(defaults.value)) };
    }
    if ('x' in f || 'y' in f || 'x' in defaults || 'y' in defaults) {
      return { x: num(f.x, num(defaults.x)), y: num(f.y, num(defaults.y)) };
    }
    if (f.color !== undefined || f.rgba !== undefined || 'color' in defaults) {
      return { color: f.color || f.rgba || defaults.color };
    }
    if ('name' in f || 'name' in defaults) {
      return { name: f.name !== undefined ? f.name : defaults.name };
    }
    if ('inherit' in f || 'inherit' in defaults) {
      return { inherit: f.inherit !== undefined ? f.inherit : defaults.inherit };
    }
    if ('vertices' in f) return { vertices: f.vertices };
    if ('offsets' in f) return { offsets: f.offsets };
    return {};
  }

  function interpolateValues(a, b, t) {
    const out = {};
    for (const key of Object.keys(a)) {
      const va = a[key], vb = b[key];
      if (typeof va === 'number' && typeof vb === 'number') {
        out[key] = va + (vb - va) * t;
      } else if (Array.isArray(va) && Array.isArray(vb) && va.length === vb.length) {
        out[key] = va.map((x, i) =>
          typeof x === 'number' && typeof vb[i] === 'number' ? x + (vb[i] - x) * t : (t < 0.5 ? x : vb[i])
        );
      } else if ((key === 'color' || key === 'rgba') && typeof va === 'string' && typeof vb === 'string') {
        const ca = parseColorChannels(va), cb = parseColorChannels(vb);
        out[key] = ca && cb
          ? formatColorChannels(ca.map((x, i) => x + (cb[i] - x) * t))
          : (t < 0.5 ? va : vb);
      } else {
        out[key] = t < 0.5 ? va : vb;
      }
    }
    return out;
  }

  function sampleFrames(frames, time, fallback, defaults = {}, channel = 0) {
    if (!frames || !frames.length) return fallback;
    if (time <= frames[0].time) return frameValue(frames[0], defaults);
    const last = frames[frames.length - 1];
    if (time >= last.time) return frameValue(last, defaults);
    for (let i = 0; i < frames.length - 1; i++) {
      const f0 = frames[i], f1 = frames[i + 1];
      if (time >= f0.time && time <= f1.time) {
        const v0 = frameValue(f0, defaults), v1 = frameValue(f1, defaults);
        if (f0.curve === 'stepped' || f0.curve === 'step') return v0;
        const span = f1.time - f0.time;
        const alpha = span > 0 ? (time - f0.time) / span : 0;
        // 多通道时间轴（translate/scale/shear）按通道各取 4 个控制点
        const begin = channel * 4;
        const curve = Array.isArray(f0.curve) && f0.curve.length >= begin + 4
          ? f0.curve.slice(begin, begin + 4)
          : null;
        if (curve && state.curveAbsolute) {
          // Spine 4.x：控制点为绝对坐标，直接按当前时间求绝对属性值
          const out = {};
          for (const key of Object.keys(v0)) {
            const a = v0[key], b = v1[key];
            if ((key === 'color' || key === 'rgba') && typeof a === 'string' && typeof b === 'string') {
              // 4.x rgba 曲线按 R/G/B/A 四通道各取 4 个绝对控制点
              const ca = parseColorChannels(a), cb = parseColorChannels(b);
              if (ca && cb) {
                out[key] = formatColorChannels(ca.map((x, c) => {
                  const begin = c * 4;
                  const cc = Array.isArray(f0.curve) && f0.curve.length >= begin + 4
                    ? f0.curve.slice(begin, begin + 4) : null;
                  return cc
                    ? sampleBezierAbsolute(f0.time, x, cc[0], cc[1], cc[2], cc[3], f1.time, cb[c], time)
                    : x + (cb[c] - x) * alpha;
                }));
              } else {
                out[key] = a;
              }
            } else if (Array.isArray(a) && Array.isArray(b) && a.length === b.length) {
              // deform 数组：曲线 0->1 表示整体插值进度
              const p = sampleBezierAbsolute(f0.time, 0, curve[0], curve[1], curve[2], curve[3], f1.time, 1, time);
              out[key] = a.map((x, i) => x + (b[i] - x) * p);
            } else if (typeof a === 'number' && typeof b === 'number') {
              out[key] = sampleBezierAbsolute(f0.time, a, curve[0], curve[1], curve[2], curve[3], f1.time, b, time);
            } else {
              out[key] = a;
            }
          }
          return out;
        }
        const factor = curve ? cubicBezierY(curve, alpha) : alpha;
        return interpolateValues(v0, v1, factor);
      }
    }
    return frameValue(last, defaults);
  }

  function lastFrameBefore(frames, time) {
    if (!frames || !frames.length) return null;
    let found = frames[0];
    for (const f of frames) {
      // 空关键帧 {} 表示 time = 0
      if (num(f.time, 0) <= time) found = f;
      else break;
    }
    return found;
  }

  function computeDuration(anim) {
    if (!anim) return 0;
    let max = 0;
    const scan = (frames) => {
      if (Array.isArray(frames) && frames.length) {
        const t = frames[frames.length - 1].time;
        if (typeof t === 'number' && t > max) max = t;
      }
    };
    for (const bone of Object.values(anim.bones || {})) {
      for (const timeline of Object.values(bone || {})) scan(timeline);
    }
    for (const slot of Object.values(anim.slots || {})) {
      for (const timeline of Object.values(slot || {})) scan(timeline);
    }
    scan(anim.drawOrder);
    const scanDeform = (node) => {
      if (!node || typeof node !== 'object') return;
      if (Array.isArray(node) && node.length && typeof node[0] === 'object' && 'time' in node[0]) {
        scan(node);
      } else {
        for (const child of Object.values(node)) scanDeform(child);
      }
    };
    scanDeform(anim.deform);
    return max;
  }

  /** 一次性规范化 3.x / 4.1 / 4.2 动画数据，避免每帧重复处理 */
  function normalizeAnimations(data) {
    const skins = normalizeSkins(data);
    const findBaseAttachment = (skinName, slotName, attName) => {
      const order = [skins.find((s) => s.name === 'default'), skins.find((s) => s.name === skinName)];
      for (const s of order) {
        const att = s?.slots?.[slotName]?.[attName];
        if (att && Array.isArray(att.vertices)) return att;
      }
      return null;
    };
    const normFrames = (frames) => {
      if (!Array.isArray(frames)) return;
      for (const f of frames) if (f && typeof f === 'object' && f.time === undefined) f.time = 0;
      frames.sort((a, b) => (a?.time || 0) - (b?.time || 0));
    };

    for (const anim of Object.values(data.animations || {})) {
      // Spine 4.2 将 deform 时间轴移至 animations.*.attachments
      if (anim.attachments && !anim.deform) {
        anim.deform = {};
        for (const [skinName, slots] of Object.entries(anim.attachments)) {
          anim.deform[skinName] = {};
          for (const [slotName, atts] of Object.entries(slots || {})) {
            anim.deform[skinName][slotName] = {};
            for (const [attName, info] of Object.entries(atts || {})) {
              if (Array.isArray(info)) anim.deform[skinName][slotName][attName] = info;
              else if (info?.deform) anim.deform[skinName][slotName][attName] = info.deform;
            }
          }
        }
      }

      for (const timelines of Object.values(anim.bones || {})) {
        for (const frames of Object.values(timelines || {})) normFrames(frames);
      }
      for (const timelines of Object.values(anim.slots || {})) {
        for (const frames of Object.values(timelines || {})) normFrames(frames);
      }
      normFrames(anim.drawOrder);

      // deform 的 vertices 为相对偏移，按 offset 展开为完整长度数组以便插值
      const walkDeform = (node, skinName, slotName, attName) => {
        if (!node || typeof node !== 'object') return;
        if (Array.isArray(node) && node.length && typeof node[0] === 'object' && 'time' in node[0]) {
          normFrames(node);
          const att = findBaseAttachment(skinName, slotName, attName);
          // 官方 deform 长度：加权网格 (vertices.length / 3) << 1（每骨骼影响条目一对 dx,dy），
          // 非加权网格与 vertices 等长
          const weighted = att && att.uvs && att.vertices.length > att.uvs.length;
          const baseLen = att
            ? (weighted ? (att.vertices.length / 3) << 1 : att.vertices.length)
            : Math.max(0, ...node.map((f) => num(f.offset, 0) + (f.vertices?.length || 0)));
          if (baseLen <= 0) return;
          for (const f of node) {
            const full = new Array(baseLen).fill(0);
            if (f.vertices) {
              const off = num(f.offset, 0);
              for (let i = 0; i < f.vertices.length && off + i < baseLen; i++) {
                full[off + i] = f.vertices[i];
              }
            }
            f.vertices = full;
          }
          return;
        }
        for (const [key, child] of Object.entries(node)) {
          if (skinName === null) walkDeform(child, key, null, null);
          else if (slotName === null) walkDeform(child, skinName, key, null);
          else if (attName === null) walkDeform(child, skinName, slotName, key);
          else walkDeform(child, skinName, slotName, attName);
        }
      };
      walkDeform(anim.deform, null, null, null);
    }
  }

  function loadImage(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('贴图解码失败'));
      img.src = src;
    });
  }

  // ---------------------------------------------------------------------------
  // 图集纹理预处理：生成 y-up 坐标系可用的翻转画布，并校正旋转 region
  // ---------------------------------------------------------------------------
  async function prepareTextures(bundle) {
    state.textures.clear();
    state.regionCache.clear();
    const atlas = bundle.atlas;
    if (!atlas) return;

    for (const page of atlas.pages) {
      const dataUri = bundle.textures?.[page.name];
      if (!dataUri) continue;
      let img;
      try {
        img = await loadImage(dataUri);
      } catch (e) {
        continue;
      }
      const W = img.naturalWidth || page.width;
      const H = img.naturalHeight || page.height;
      const sxScale = page.width > 0 ? W / page.width : 1;
      const syScale = page.height > 0 ? H / page.height : 1;

      // 垂直翻转整页：在 y-up 世界坐标中直接 drawImage 即可得到正确朝向
      const flipped = document.createElement('canvas');
      flipped.width = W;
      flipped.height = H;
      const fctx = flipped.getContext('2d');
      fctx.translate(0, H);
      fctx.scale(1, -1);
      fctx.drawImage(img, 0, 0, W, H);
      state.textures.set(page.name, { canvas: flipped, original: img, width: W, height: H, sxScale, syScale });
    }

    for (const region of Object.values(atlas.regions || {})) {
      const tex = state.textures.get(region.page);
      if (!tex) continue;
      const sw = region.width * tex.sxScale;
      const sh = region.height * tex.syScale;
      const sx = region.x * tex.sxScale;
      const sy = region.y * tex.syScale;
      if (sw <= 0 || sh <= 0) continue;

      // 按 offsets 把裁剪区域放回 origWidth × origHeight 的完整画布，
      // 保证 UV 0..1 与原图一致（3.x/4.1 的 offsets 为 0 时等价于直接使用裁剪区域）
      const ow = (region.origWidth || region.width) * tex.sxScale;
      const oh = (region.origHeight || region.height) * tex.syScale;
      const ox = region.offsetX * tex.sxScale;
      const oy = region.offsetY * tex.syScale;
      const full = document.createElement('canvas');
      full.width = Math.round(ow);
      full.height = Math.round(oh);
      const fctx = full.getContext('2d');

      if (region.rotated) {
        // 图集内裁剪框顺时针旋转 90° 还原，再按 offsets 放回完整画布
        const raw = document.createElement('canvas');
        raw.width = Math.round(sw);
        raw.height = Math.round(sh);
        raw.getContext('2d').drawImage(tex.original, sx, sy, sw, sh, 0, 0, sw, sh);
        const rot = document.createElement('canvas');
        rot.width = Math.round(sh);
        rot.height = Math.round(sw);
        const rctx = rot.getContext('2d');
        rctx.translate(sh, 0);
        rctx.rotate(Math.PI / 2);
        rctx.drawImage(raw, 0, 0);
        fctx.drawImage(rot, ox, oh - oy - rot.height);
      } else {
        fctx.drawImage(tex.original, sx, sy, sw, sh, ox, oh - oy - sh, sw, sh);
      }

      // 垂直翻转供 y-up 坐标系使用
      const flipped = document.createElement('canvas');
      flipped.width = full.width;
      flipped.height = full.height;
      const flctx = flipped.getContext('2d');
      flctx.translate(0, flipped.height);
      flctx.scale(1, -1);
      flctx.drawImage(full, 0, 0);
      state.regionCache.set(region.name, {
        canvas: flipped, sx: 0, sy: 0, sw: flipped.width, sh: flipped.height, region,
      });
    }
  }

  // ---------------------------------------------------------------------------
  // 皮肤与骨架初始化
  // ---------------------------------------------------------------------------
  function normalizeSkins(data) {
    const raw = data.skins;
    const list = [];
    if (Array.isArray(raw)) {
      for (const skin of raw) {
        list.push({
          name: skin.name || 'default',
          // Spine 4.2 使用 attachments，4.1 及更早使用 slots
          slots: skin.attachments || skin.slots || {},
          bones: skin.bones || [],
        });
      }
    } else if (raw && typeof raw === 'object') {
      for (const [name, skin] of Object.entries(raw)) {
        list.push({ name, slots: skin?.slots || {}, bones: skin?.bones || [] });
      }
    }
    if (list.length === 0) list.push({ name: 'default', slots: {}, bones: [] });
    return list;
  }

  function mergedSkin() {
    const slots = {};
    const addSkin = (skin) => {
      if (!skin) return;
      for (const [slotName, attachments] of Object.entries(skin.slots || {})) {
        if (!slots[slotName]) slots[slotName] = {};
        for (const [attName, att] of Object.entries(attachments || {})) {
          slots[slotName][attName] = att;
        }
      }
    };
    const def = state.skins.find((s) => s.name === 'default');
    const selected = state.skins.find((s) => s.name === state.skinName);
    addSkin(def);
    if (selected && selected !== def) addSkin(selected);
    return { slots };
  }

  function setupSkeleton() {
    const data = state.data;
    state.bones = [];
    state.boneMap.clear();
    state.slots = [];
    state.slotMap.clear();
    state.drawOrder = [];
    state.deformMap.clear();

    for (const def of data.bones || []) {
      const bone = {
        name: def.name,
        parentName: def.parent || null,
        parent: null,
        x: num(def.x), y: num(def.y),
        rotation: num(def.rotation),
        scaleX: num(def.scaleX, 1), scaleY: num(def.scaleY, 1),
        shearX: num(def.shearX), shearY: num(def.shearY),
        length: num(def.length, 0),
        transform: def.transform || 'normal',
        inherit: def.inherit || (def.inheritRotation === false
          ? (def.inheritScale === false ? 'onlyTranslation' : 'noRotationOrReflection')
          : (def.inheritScale === false ? 'noScale' : 'normal')),
        a: 1, b: 0, c: 0, d: 1, worldX: 0, worldY: 0,
      };
      state.bones.push(bone);
      state.boneMap.set(bone.name, bone);
    }
    for (const bone of state.bones) {
      bone.parent = bone.parentName ? state.boneMap.get(bone.parentName) || null : null;
    }

    for (const def of data.slots || []) {
      const slot = {
        name: def.name,
        boneName: def.bone,
        attachmentName: def.attachment || null,
        color: def.color || 'ffffffff',
        blend: def.blend || 'normal',
      };
      state.slots.push(slot);
      state.slotMap.set(slot.name, slot);
      state.drawOrder.push(slot);
    }
    computeWorldTransforms();
  }

  /**
   * 按 Spine 官方 Bone.updateWorldTransform 计算世界矩阵：world = parent * local，
   * 并支持 inherit（normal / onlyTranslation / noRotationOrReflection / noScale / noScaleOrReflection）。
   */
  function computeWorldTransforms() {
    for (const bone of state.bones) {
      const p = bone.parent;
      const x = bone.x, y = bone.y;
      const rot = bone.rotation;
      const sx = bone.scaleX, sy = bone.scaleY;
      const rx = deg(rot + bone.shearX);
      const ry = deg(rot + 90 + bone.shearY);
      const la = Math.cos(rx) * sx;
      const lb = Math.cos(ry) * sy;
      const lc = Math.sin(rx) * sx;
      const ld = Math.sin(ry) * sy;
      if (p) {
        const pa = p.a, pb = p.b, pc = p.c, pd = p.d;
        bone.worldX = pa * x + pb * y + p.worldX;
        bone.worldY = pc * x + pd * y + p.worldY;
        switch (bone.inherit) {
          case 'onlyTranslation':
            bone.a = la; bone.b = lb; bone.c = lc; bone.d = ld;
            break;
          case 'noRotationOrReflection': {
            let na = pa, nb = pb, nc = pc, nd = pd;
            const s = na * na + nc * nc;
            let prx;
            if (s > 0.0001) {
              const t = Math.abs(na * nd - nb * nc) / s;
              nb = nc * t;
              nd = na * t;
              prx = Math.atan2(nc, na) * 180 / Math.PI;
            } else {
              na = 0; nc = 0;
              prx = 90 - Math.atan2(nd, nb) * 180 / Math.PI;
            }
            const rx2 = deg(rot + bone.shearX - prx);
            const ry2 = deg(rot + 90 + bone.shearY - prx);
            const l2a = Math.cos(rx2) * sx, l2b = Math.cos(ry2) * sy;
            const l2c = Math.sin(rx2) * sx, l2d = Math.sin(ry2) * sy;
            bone.a = na * l2a - nb * l2c;
            bone.b = na * l2b - nb * l2d;
            bone.c = nc * l2a + nd * l2c;
            bone.d = nc * l2b + nd * l2d;
            break;
          }
          case 'noScale':
          case 'noScaleOrReflection': {
            const r = deg(rot);
            const cos = Math.cos(r), sin = Math.sin(r);
            let za = pa * cos + pb * sin;
            let zc = pc * cos + pd * sin;
            let s = Math.hypot(za, zc);
            if (s > 0.00001) { za /= s; zc /= s; }
            s = Math.hypot(za, zc);
            if (bone.inherit === 'noScale' && (pa * pd - pb * pc < 0)) s = -s;
            const r2 = Math.PI / 2 + Math.atan2(zc, za);
            const zb = Math.cos(r2) * s, zd = Math.sin(r2) * s;
            bone.a = za * la + zb * lc;
            bone.b = za * lb + zb * ld;
            bone.c = zc * la + zd * lc;
            bone.d = zc * lb + zd * ld;
            break;
          }
          case 'normal':
          default:
            bone.a = pa * la + pb * lc;
            bone.b = pa * lb + pb * ld;
            bone.c = pc * la + pd * lc;
            bone.d = pc * lb + pd * ld;
            break;
        }
      } else {
        bone.a = la; bone.b = lb; bone.c = lc; bone.d = ld;
        bone.worldX = x; bone.worldY = y;
      }
    }
  }

  function applyAnimation() {
    setupSkeleton();
    const anim = state.anim;
    const t = state.time;
    if (!anim) return;

    // 骨骼时间轴
    for (const [boneName, timelines] of Object.entries(anim.bones || {})) {
      const bone = state.boneMap.get(boneName);
      if (!bone || !timelines) continue;
      if (timelines.rotate) {
        bone.rotation += sampleFrames(timelines.rotate, t, { value: 0 }, { value: 0 }).value;
      }
      if (timelines.inherit) {
        const frame = lastFrameBefore(timelines.inherit, t);
        if (frame && frame.time <= t && frame.inherit) bone.inherit = frame.inherit;
      }
      if (timelines.translate) {
        const x = sampleFrames(timelines.translate, t, { x: 0 }, { x: 0, y: 0 }, 0).x;
        const y = sampleFrames(timelines.translate, t, { y: 0 }, { x: 0, y: 0 }, 1).y;
        bone.x += x; bone.y += y;
      }
      // Spine 4.2 支持单轴平移时间轴
      if (timelines.translatex) {
        bone.x += sampleFrames(timelines.translatex, t, { value: 0 }, { value: 0 }).value;
      }
      if (timelines.translatey) {
        bone.y += sampleFrames(timelines.translatey, t, { value: 0 }, { value: 0 }).value;
      }
      if (timelines.scale) {
        const x = sampleFrames(timelines.scale, t, { x: 1 }, { x: 1, y: 1 }, 0).x;
        const y = sampleFrames(timelines.scale, t, { y: 1 }, { x: 1, y: 1 }, 1).y;
        bone.scaleX *= x; bone.scaleY *= y;
      }
      if (timelines.shear) {
        const x = sampleFrames(timelines.shear, t, { x: 0 }, { x: 0, y: 0 }, 0).x;
        const y = sampleFrames(timelines.shear, t, { y: 0 }, { x: 0, y: 0 }, 1).y;
        bone.shearX += x; bone.shearY += y;
      }
    }

    // 槽位时间轴
    for (const [slotName, timelines] of Object.entries(anim.slots || {})) {
      const slot = state.slotMap.get(slotName);
      if (!slot || !timelines) continue;
      if (timelines.attachment) {
        // 附件时间轴是阶跃的：首个关键帧之前的时刻应保留槽位默认附件
        const frame = lastFrameBefore(timelines.attachment, t);
        if (frame && frame.time <= t) slot.attachmentName = frame.name !== undefined ? frame.name : null;
      }
      const colorTL = timelines.color || timelines.rgba;
      if (colorTL) {
        const v = sampleFrames(colorTL, t, { color: slot.color }, { color: 'ffffffff' });
        if (v.color) slot.color = v.color;
      }
    }

    // drawOrder 时间轴
    if (Array.isArray(anim.drawOrder)) {
      const frame = lastFrameBefore(anim.drawOrder, t);
      if (frame?.offsets?.length) {
        const order = state.slots.slice();
        for (const off of frame.offsets) {
          const idx = order.findIndex((s) => s.name === off.slot);
          if (idx < 0) continue;
          const [slot] = order.splice(idx, 1);
          const target = clamp(idx + num(off.offset), 0, order.length);
          order.splice(target, 0, slot);
        }
        state.drawOrder = order;
      }
    }

    // deform 时间轴：帧中 vertices 是相对偏移数组，应用时按骨骼影响条目顺序叠加
    const scanDeform = (node, slotName, attName) => {
      if (!node || typeof node !== 'object') return;
      if (Array.isArray(node) && node.length && typeof node[0] === 'object' && 'time' in node[0]) {
        const v = sampleFrames(node, t, null, {});
        if (v?.vertices) state.deformMap.set(`${slotName}|${attName}`, v.vertices);
        return;
      }
      for (const [key, child] of Object.entries(node)) {
        if (slotName === null) scanDeform(child, key, null);
        else if (attName === null) scanDeform(child, slotName, key);
        else scanDeform(child, slotName, attName);
      }
    };
    scanDeform(anim.deform, null, null);

    computeWorldTransforms();
  }

  // ---------------------------------------------------------------------------
  // 绘制
  // ---------------------------------------------------------------------------
  function resizeCanvas() {
    const rect = els.stage.getBoundingClientRect();
    state.dpr = Math.min(window.devicePixelRatio || 1, 2);
    state.width = Math.max(1, rect.width);
    state.height = Math.max(1, rect.height);
    els.canvas.width = Math.round(state.width * state.dpr);
    els.canvas.height = Math.round(state.height * state.dpr);
  }

  function setWorldTransform() {
    ctx.setTransform(state.dpr, 0, 0, state.dpr, 0, 0);
    ctx.translate(state.width / 2 + state.panX, state.height / 2 + state.panY);
    ctx.scale(state.zoom, -state.zoom);
  }

  function fitView() {
    const sk = state.data?.skeleton || {};
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    const include = (x, y, pad = 40) => {
      if (x - pad < minX) minX = x - pad;
      if (y - pad < minY) minY = y - pad;
      if (x + pad > maxX) maxX = x + pad;
      if (y + pad > maxY) maxY = y + pad;
    };

    for (const bone of state.bones) {
      include(bone.worldX, bone.worldY, 10);
      include(bone.worldX + bone.a * bone.length, bone.worldY + bone.c * bone.length, 10);
    }

    const skin = mergedSkin();
    for (const slot of state.slots) {
      const att = skin.slots[slot.name]?.[slot.attachmentName];
      const bone = state.boneMap.get(slot.boneName);
      if (!att || !bone) continue;
      const isMesh = att.type === 'mesh' || (Array.isArray(att.vertices) && att.vertices.length > 8);
      if (isMesh) {
        const verts = computeMeshWorldVertices(att, slot, slot.attachmentName);
        for (let i = 0; i + 1 < verts.length; i += 2) include(verts[i], verts[i + 1], 0);
        continue;
      }
      const w = num(att.width, 60), h = num(att.height, 60);
      const cx = bone.worldX + bone.a * num(att.x) + bone.b * num(att.y);
      const cy = bone.worldY + bone.c * num(att.x) + bone.d * num(att.y);
      include(cx - w, cy - h, 0);
      include(cx + w, cy + h, 0);
    }

    if (!Number.isFinite(minX)) {
      minX = -(sk.width || 200) / 2;
      maxX = (sk.width || 200) / 2;
      minY = -(sk.height || 200) / 2;
      maxY = (sk.height || 200) / 2;
    }
    const bw = Math.max(10, maxX - minX);
    const bh = Math.max(10, maxY - minY);
    state.zoom = clamp(Math.min((state.width * 0.8) / bw, (state.height * 0.8) / bh), 0.02, 20);
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    state.panX = -cx * state.zoom;
    state.panY = cy * state.zoom;
    state.fitted = true;
  }

  function drawGrid() {
    if (!state.showGrid) return;
    ctx.setTransform(state.dpr, 0, 0, state.dpr, 0, 0);
    const step = 48;
    const ox = ((state.panX % step) + step) % step;
    const oy = ((state.panY % step) + step) % step;
    ctx.strokeStyle = getComputedStyle(document.documentElement)
      .getPropertyValue('--vscode-editorWidget-border').trim() || 'rgba(128,128,128,0.18)';
    ctx.globalAlpha = 0.35;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = ox; x < state.width; x += step) {
      ctx.moveTo(x + 0.5, 0); ctx.lineTo(x + 0.5, state.height);
    }
    for (let y = oy; y < state.height; y += step) {
      ctx.moveTo(0, y + 0.5); ctx.lineTo(state.width, y + 0.5);
    }
    ctx.stroke();
    ctx.globalAlpha = 1;
  }

  function findRegion(att, slotName, attName) {
    // Spine 4.2 的 region 附件不带图像名，需用附件名查图集
    const keys = [att.path, att.name, att.filename, attName, slotName];
    for (const key of keys) {
      if (key && state.regionCache.has(key)) return state.regionCache.get(key);
    }
    return null;
  }

  function drawTexturedTriangle(img, s0, s1, s2, d0, d1, d2) {
    const denom = (s1[0] - s0[0]) * (s2[1] - s0[1]) - (s2[0] - s0[0]) * (s1[1] - s0[1]);
    if (Math.abs(denom) < 1e-6) return;
    const a = ((d1[0] - d0[0]) * (s2[1] - s0[1]) - (d2[0] - d0[0]) * (s1[1] - s0[1])) / denom;
    const b = ((d1[1] - d0[1]) * (s2[1] - s0[1]) - (d2[1] - d0[1]) * (s1[1] - s0[1])) / denom;
    const c = ((d2[0] - d0[0]) * (s1[0] - s0[0]) - (d1[0] - d0[0]) * (s2[0] - s0[0])) / denom;
    const d = ((d2[1] - d0[1]) * (s1[0] - s0[0]) - (d1[1] - d0[1]) * (s2[0] - s0[0])) / denom;
    const e = d0[0] - a * s0[0] - c * s0[1];
    const f = d0[1] - b * s0[0] - d * s0[1];
    // 裁剪三角形向外微扩 0.6 屏幕像素，消除相邻三角形之间的抗锯齿缝隙
    const cx = (d0[0] + d1[0] + d2[0]) / 3;
    const cy = (d0[1] + d1[1] + d2[1]) / 3;
    const pad = 0.6 / state.zoom;
    const expand = (p) => {
      const dx = p[0] - cx, dy = p[1] - cy;
      const len = Math.hypot(dx, dy) || 1;
      return [p[0] + (dx / len) * pad, p[1] + (dy / len) * pad];
    };
    const e0 = expand(d0), e1 = expand(d1), e2 = expand(d2);
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(e0[0], e0[1]);
    ctx.lineTo(e1[0], e1[1]);
    ctx.lineTo(e2[0], e2[1]);
    ctx.closePath();
    ctx.clip();
    ctx.transform(a, b, c, d, e, f);
    ctx.drawImage(img, 0, 0);
    ctx.restore();
  }

  function drawPlaceholder(w, h, label) {
    ctx.fillStyle = 'rgba(255,140,80,0.28)';
    ctx.strokeStyle = 'rgba(255,140,80,0.9)';
    ctx.lineWidth = 1 / state.zoom;
    ctx.fillRect(-w / 2, -h / 2, w, h);
    ctx.strokeRect(-w / 2, -h / 2, w, h);
    ctx.save();
    ctx.scale(1, -1);
    ctx.fillStyle = ACCENT;
    ctx.font = `${Math.max(8, 11 / state.zoom)}px sans-serif`;
    ctx.fillText(label || '?', -w / 2 + 2, -h / 2 + 12 / state.zoom);
    ctx.restore();
  }

  function drawRegion(att, slot, skin, attName) {
    const cached = findRegion(att, slot.name, attName);
    const w = num(att.width, cached?.region.origWidth || cached?.sw || 0);
    const h = num(att.height, cached?.region.origHeight || cached?.sh || 0);

    // offsets 已在重建 region 画布时应用，这里不再重复叠加
    ctx.translate(num(att.x), num(att.y));
    ctx.rotate(deg(num(att.rotation)));
    ctx.scale(num(att.scaleX, 1), num(att.scaleY, 1));

    if (cached) {
      ctx.drawImage(cached.canvas, cached.sx, cached.sy, cached.sw, cached.sh, -w / 2, -h / 2, w, h);
    } else {
      drawPlaceholder(w || 20, h || 20, att.path || att.filename || att.name || slot.name);
    }

    if (state.showSlots) {
      ctx.strokeStyle = ACCENT;
      ctx.lineWidth = 1 / state.zoom;
      ctx.strokeRect(-w / 2, -h / 2, w, h);
    }
  }

  /**
   * 计算 mesh 顶点的世界坐标。
   * Spine 4.2 加权网格编码：[boneCount, boneIdx, bindX, bindY, weight, ...]，
   * 权重与对应骨骼世界矩阵相乘后累加（顶点数 > UV 数时为加权网格）。
   */
  function computeMeshWorldVertices(att, slot, attName) {
    const deform =
      state.deformMap.get(`${slot.name}|${attName}`) ||
      state.deformMap.get(`${slot.name}|${att.name || ''}`) ||
      state.deformMap.get(`${slot.name}|null`);
    const raw = att.vertices || [];
    const uvs = att.uvs || [];
    const bone = state.boneMap.get(slot.boneName);
    const out = [];
    if (raw.length > uvs.length) {
      let i = 0, d = 0;
      while (i < raw.length) {
        const cnt = raw[i++];
        if (!Number.isInteger(cnt) || cnt < 1 || cnt > 16) break;
        let wx = 0, wy = 0;
        for (let k = 0; k < cnt; k++) {
          const bIdx = raw[i++];
          const bx = raw[i++] + (deform ? deform[d++] || 0 : 0);
          const by = raw[i++] + (deform ? deform[d++] || 0 : 0);
          const w = raw[i++];
          const b = state.bones[bIdx];
          if (!b) continue;
          wx += w * (b.a * bx + b.b * by + b.worldX);
          wy += w * (b.c * bx + b.d * by + b.worldY);
        }
        out.push(wx, wy);
      }
    } else if (bone) {
      for (let i = 0; i + 1 < raw.length; i += 2) {
        const x = raw[i] + (deform ? deform[i] || 0 : 0);
        const y = raw[i + 1] + (deform ? deform[i + 1] || 0 : 0);
        out.push(
          bone.a * x + bone.b * y + bone.worldX,
          bone.c * x + bone.d * y + bone.worldY
        );
      }
    }
    return out;
  }

  function drawMesh(att, slot, attName) {
    const vertices = computeMeshWorldVertices(att, slot, attName);
    const triangles = att.triangles || [];
    const uvs = att.uvs || [];
    const cached = findRegion(att, slot.name, attName);
    const nVerts = Math.floor(vertices.length / 2);

    if (cached) {
      for (let i = 0; i < triangles.length; i += 3) {
        const i0 = triangles[i], i1 = triangles[i + 1], i2 = triangles[i + 2];
        if (i0 >= nVerts || i1 >= nVerts || i2 >= nVerts) continue;
        const src = [i0, i1, i2].map((idx) => [
          cached.sx + (uvs[idx * 2] || 0) * cached.sw,
          cached.sy + (1 - (uvs[idx * 2 + 1] || 0)) * cached.sh,
        ]);
        const dst = [i0, i1, i2].map((idx) => [vertices[idx * 2], vertices[idx * 2 + 1]]);
        drawTexturedTriangle(cached.canvas, src[0], src[1], src[2], dst[0], dst[1], dst[2]);
      }
    } else {
      ctx.fillStyle = 'rgba(255,140,80,0.25)';
      ctx.beginPath();
      for (let i = 0; i < triangles.length; i += 3) {
        ctx.moveTo(vertices[triangles[i] * 2], vertices[triangles[i] * 2 + 1]);
        ctx.lineTo(vertices[triangles[i + 1] * 2], vertices[triangles[i + 1] * 2 + 1]);
        ctx.lineTo(vertices[triangles[i + 2] * 2], vertices[triangles[i + 2] * 2 + 1]);
      }
      ctx.closePath();
      ctx.fill();
    }

    if (state.showMesh || state.showSlots) {
      ctx.strokeStyle = state.showMesh ? ACCENT : 'rgba(255,180,80,0.8)';
      ctx.lineWidth = 1 / state.zoom;
      for (let i = 0; i < triangles.length; i += 3) {
        const p = [triangles[i], triangles[i + 1], triangles[i + 2]];
        ctx.beginPath();
        ctx.moveTo(vertices[p[0] * 2], vertices[p[0] * 2 + 1]);
        for (let k = 1; k < 3; k++) ctx.lineTo(vertices[p[k] * 2], vertices[p[k] * 2 + 1]);
        ctx.closePath();
        ctx.stroke();
      }
    }
  }

  function drawBoundingBox(att) {
    if (!state.showSlots && !state.showMesh) return;
    const v = att.vertices || [];
    if (v.length < 4) return;
    ctx.strokeStyle = 'rgba(120,220,160,0.9)';
    ctx.lineWidth = 1 / state.zoom;
    ctx.beginPath();
    ctx.moveTo(v[0], v[1]);
    for (let i = 2; i < v.length; i += 2) ctx.lineTo(v[i], v[i + 1]);
    ctx.closePath();
    ctx.stroke();
  }

  function render() {
    ctx.setTransform(state.dpr, 0, 0, state.dpr, 0, 0);
    ctx.clearRect(0, 0, state.width, state.height);
    drawGrid();
    if (!state.data) return;

    setWorldTransform();
    const skin = mergedSkin();

    for (const slot of state.drawOrder) {
      const bone = state.boneMap.get(slot.boneName);
      if (!bone) continue;
      const attName = slot.attachmentName;
      if (!attName) continue;
      const att = skin.slots[slot.name]?.[attName];
      if (!att) continue;

      const isMesh = att.type === 'mesh' || (Array.isArray(att.vertices) && att.vertices.length > 8);
      // mesh 附件也可能带 edges 字段，只有显式 type 才是 boundingbox
      const isBB = att.type === 'boundingbox';
      ctx.save();
      // mesh 顶点已换算到世界坐标；其余附件在骨骼局部坐标系下绘制
      if (!isMesh) ctx.transform(bone.a, bone.c, bone.b, bone.d, bone.worldX, bone.worldY);
      const rgba = hexToRgba(slot.color, null);
      if (rgba) {
        const m = rgba.match(/rgba\((\d+),(\d+),(\d+),([\d.]+)\)/);
        if (m) ctx.globalAlpha = parseFloat(m[4]);
      }
      if (slot.blend === 'additive') ctx.globalCompositeOperation = 'lighter';
      else if (slot.blend === 'multiply') ctx.globalCompositeOperation = 'multiply';
      else if (slot.blend === 'screen') ctx.globalCompositeOperation = 'screen';

      if (isBB) drawBoundingBox(att);
      else if (isMesh) drawMesh(att, slot, attName);
      else drawRegion(att, slot, skin, attName);
      ctx.restore();
    }

    // 骨骼线叠加
    if (state.showBones || state.selectedBone) {
      setWorldTransform();
      for (const bone of state.bones) {
        const active = state.selectedBone === bone.name;
        if (!state.showBones && !active) continue;
        const len = bone.length || 24;
        ctx.strokeStyle = active ? '#ff4d4f' : ACCENT;
        ctx.fillStyle = active ? '#ff4d4f' : ACCENT;
        ctx.lineWidth = (active ? 2 : 1.2) / state.zoom;
        ctx.beginPath();
        ctx.moveTo(bone.worldX, bone.worldY);
        ctx.lineTo(bone.worldX + bone.a * len, bone.worldY + bone.c * len);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(bone.worldX, bone.worldY, (active ? 4.5 : 3) / state.zoom, 0, Math.PI * 2);
        ctx.fill();
        if (active) {
          ctx.save();
          ctx.scale(1, -1);
          ctx.font = `${Math.max(10, 12 / state.zoom)}px sans-serif`;
          ctx.fillText(bone.name, bone.worldX + 6 / state.zoom, bone.worldY - 6 / state.zoom);
          ctx.restore();
        }
      }
    }
  }

  // ---------------------------------------------------------------------------
  // UI
  // ---------------------------------------------------------------------------
  function showNotice(bundle) {
    const messages = [...(bundle.warnings || []), ...(bundle.errors || [])];
    if (!messages.length) {
      els.notice.classList.add('hidden');
      return;
    }
    els.notice.classList.remove('hidden');
    els.notice.classList.toggle('error', (bundle.errors || []).length > 0);
    els.notice.textContent = messages.join('  |  ');
  }

  function buildTree() {
    els.tree.innerHTML = '';
    const section = document.createElement('div');
    section.className = 'tree-section';
    section.textContent = `骨骼 (${state.bones.length})`;
    els.tree.appendChild(section);

    const children = new Map();
    for (const bone of state.bones) {
      const key = bone.parentName || '';
      if (!children.has(key)) children.set(key, []);
      children.get(key).push(bone);
    }
    const renderBranch = (parentName, depth) => {
      for (const bone of children.get(parentName) || []) {
        const item = document.createElement('div');
        item.className = 'tree-item' + (state.selectedBone === bone.name ? ' selected' : '');
        item.style.paddingLeft = `${8 + depth * 12}px`;
        const glyph = document.createElement('span');
        glyph.className = 'glyph';
        glyph.textContent = depth === 0 ? '◆' : '└';
        const label = document.createElement('span');
        label.textContent = bone.name;
        item.append(glyph, label);
        item.addEventListener('click', () => {
          state.selectedBone = state.selectedBone === bone.name ? null : bone.name;
          buildTree();
          render();
        });
        els.tree.appendChild(item);
        renderBranch(bone.name, depth + 1);
      }
    };
    renderBranch('', 0);

    const slotSection = document.createElement('div');
    slotSection.className = 'tree-section';
    slotSection.textContent = `槽位 (${state.slots.length})`;
    els.tree.appendChild(slotSection);
    for (const slot of state.slots) {
      const item = document.createElement('div');
      item.className = 'tree-item';
      item.style.paddingLeft = '14px';
      const glyph = document.createElement('span');
      glyph.className = 'glyph';
      glyph.textContent = '▫';
      const label = document.createElement('span');
      label.textContent = `${slot.name} → ${slot.attachmentName || '(空)'}`;
      item.append(glyph, label);
      els.tree.appendChild(item);
    }
  }

  function updateStatus() {
    const sk = state.data?.skeleton || {};
    const pages = state.atlas?.pages.length || 0;
    const loaded = state.textures.size;
    els.statusInfo.textContent =
      `Spine ${state.bundle?.spineVersion || '?'} · 骨骼 ${state.bones.length} · ` +
      `槽位 ${state.slots.length} · 动画 ${Object.keys(state.data?.animations || {}).length} · ` +
      `图集 ${pages} 页 (贴图 ${loaded}/${pages})` +
      (sk.images ? ` · images: ${sk.images}` : '');
    els.durationLabel.textContent = `${state.duration.toFixed(2)}s`;
    els.timeLabel.textContent = `${state.time.toFixed(2)}s`;
    els.timeline.value = state.duration > 0 ? String(Math.round((state.time / state.duration) * 1000)) : '0';
    els.playBtn.textContent = state.playing ? '暂停' : '播放';
  }

  async function loadBundle(bundle) {
    state.bundle = bundle;
    showNotice(bundle);

    if (bundle.errors?.length || !bundle.skeletonData) {
      state.data = null;
      els.emptyHint.textContent = bundle.errors?.join('\n') || '无法加载骨骼数据';
      els.emptyHint.classList.remove('hidden');
      els.statusInfo.textContent = '加载失败';
      return;
    }
    els.emptyHint.classList.add('hidden');

    await prepareTextures(bundle);
    state.data = bundle.skeletonData;
    state.atlas = bundle.atlas;
    state.skins = normalizeSkins(state.data);
    // Spine 4.x 的 curve 控制点是绝对坐标，3.x 是 0~1 归一化坐标
    const major = parseInt(String(bundle.skeletonData?.skeleton?.spine || '').split('.')[0], 10);
    state.curveAbsolute = Number.isFinite(major) && major >= 4;
    normalizeAnimations(state.data);

    // 皮肤下拉
    els.skinSelect.innerHTML = '';
    for (const skin of state.skins) {
      const opt = document.createElement('option');
      opt.value = skin.name;
      opt.textContent = skin.name;
      els.skinSelect.appendChild(opt);
    }
    const defaultSkin = state.skins.find((s) => s.name === 'default') || state.skins[0];
    state.skinName = defaultSkin.name;
    els.skinSelect.value = state.skinName;

    // 动画下拉
    const anims = Object.keys(state.data.animations || {});
    els.animationSelect.innerHTML = '';
    if (anims.length === 0) {
      const opt = document.createElement('option');
      opt.value = '';
      opt.textContent = '(无动画)';
      els.animationSelect.appendChild(opt);
    } else {
      for (const name of anims) {
        const opt = document.createElement('option');
        opt.value = name;
        opt.textContent = name;
        els.animationSelect.appendChild(opt);
      }
    }

    state.fitted = false;
    // 优先播放 idle 循环动画：部分资源把 down/up 等短过渡排在前面，直接取第一个会导致节奏过快
    const defaultAnim = anims.find((n) => n.toLowerCase() === 'idle') || anims[0] || '';
    selectAnimation(defaultAnim, true);
    buildTree();
    updateStatus();
    render();
  }

  function selectAnimation(name, autoPlay = true) {
    state.animName = name;
    state.anim = state.data?.animations?.[name] || null;
    state.duration = computeDuration(state.anim);
    state.time = 0;
    state.playing = autoPlay && state.duration > 0;
    els.animationSelect.value = name;
    applyAnimation();
    if (!state.fitted) fitView();
    updateStatus();
  }

  function tick(ts) {
    if (state.lastTs && state.playing && state.duration > 0) {
      const dt = Math.min((ts - state.lastTs) / 1000, 0.1) * state.speed;
      state.time += dt;
      if (state.time >= state.duration) {
        if (state.loop) state.time %= state.duration;
        else {
          state.time = state.duration;
          state.playing = false;
        }
      }
      applyAnimation();
      updateStatus();
    }
    state.lastTs = ts;
    render();
    requestAnimationFrame(tick);
  }

  // ---------------------------------------------------------------------------
  // 事件
  // ---------------------------------------------------------------------------
  els.playBtn.addEventListener('click', () => {
    if (!state.anim || state.duration <= 0) return;
    state.playing = !state.playing;
    updateStatus();
  });
  els.stopBtn.addEventListener('click', () => {
    state.playing = false;
    state.time = 0;
    applyAnimation();
    updateStatus();
  });
  els.loopChk.addEventListener('change', () => { state.loop = els.loopChk.checked; });
  els.speedSelect.addEventListener('change', () => { state.speed = parseFloat(els.speedSelect.value) || 1; });
  els.animationSelect.addEventListener('change', () => selectAnimation(els.animationSelect.value, state.playing));
  els.skinSelect.addEventListener('change', () => {
    state.skinName = els.skinSelect.value;
    applyAnimation();
    render();
  });
  els.timeline.addEventListener('input', () => {
    state.playing = false;
    state.time = (parseInt(els.timeline.value, 10) / 1000) * state.duration;
    applyAnimation();
    updateStatus();
  });
  els.bonesChk.addEventListener('change', () => { state.showBones = els.bonesChk.checked; render(); });
  els.slotsChk.addEventListener('change', () => { state.showSlots = els.slotsChk.checked; render(); });
  els.meshChk.addEventListener('change', () => { state.showMesh = els.meshChk.checked; render(); });
  els.gridChk.addEventListener('change', () => { state.showGrid = els.gridChk.checked; render(); });
  els.toggleSidebarBtn.addEventListener('click', () => els.sidebar.classList.toggle('collapsed'));

  const zoomAt = (factor, clientX, clientY) => {
    const rect = els.canvas.getBoundingClientRect();
    const px = clientX - rect.left - state.width / 2;
    const py = clientY - rect.top - state.height / 2;
    const next = clamp(state.zoom * factor, 0.01, 40);
    const ratio = next / state.zoom;
    state.panX = px - (px - state.panX) * ratio;
    state.panY = py - (py - state.panY) * ratio;
    state.zoom = next;
    render();
  };
  els.zoomInBtn.addEventListener('click', () => zoomAt(1.25, state.width / 2, state.height / 2));
  els.zoomOutBtn.addEventListener('click', () => zoomAt(0.8, state.width / 2, state.height / 2));
  els.zoomResetBtn.addEventListener('click', () => { fitView(); updateStatus(); render(); });

  els.canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    zoomAt(e.deltaY < 0 ? 1.12 : 1 / 1.12, e.clientX, e.clientY);
  }, { passive: false });

  let dragging = false, lastX = 0, lastY = 0;
  els.canvas.addEventListener('pointerdown', (e) => {
    dragging = true;
    lastX = e.clientX; lastY = e.clientY;
    els.canvas.classList.add('dragging');
    els.canvas.setPointerCapture(e.pointerId);
  });
  els.canvas.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    state.panX += e.clientX - lastX;
    state.panY += e.clientY - lastY;
    lastX = e.clientX; lastY = e.clientY;
    render();
  });
  const endDrag = () => { dragging = false; els.canvas.classList.remove('dragging'); };
  els.canvas.addEventListener('pointerup', endDrag);
  els.canvas.addEventListener('pointercancel', endDrag);
  els.canvas.addEventListener('dblclick', () => { fitView(); render(); });

  window.addEventListener('keydown', (e) => {
    if (e.code === 'Space' && !['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement?.tagName)) {
      e.preventDefault();
      els.playBtn.click();
    }
  });

  window.addEventListener('resize', () => {
    resizeCanvas();
    render();
  });

  window.addEventListener('message', (event) => {
    const msg = event.data;
    if (!msg || msg.type !== 'load') return;
    void loadBundle(msg.bundle);
  });

  // 初始化
  resizeCanvas();
  vscode.postMessage({ type: 'ready' });
  requestAnimationFrame(tick);
})();
