/**
 * Spine .atlas 文本解析器（兼容 3.x / 4.1 / 4.2 图集格式）
 *
 * 3.x/4.1: 页属性不缩进，区域属性缩进，使用 xy/size/orig/offset/rotate
 * 4.2:     页属性与区域属性均不缩进，使用 bounds/offsets/rotate
 */

export interface AtlasPage {
  /** 图集中声明的贴图文件名，例如 "hero.png" */
  name: string;
  width: number;
  height: number;
  format: string;
  pma: boolean;
}

export interface AtlasRegion {
  name: string;
  page: string;
  /** 图集内裁剪区域（左上角为原点） */
  x: number;
  y: number;
  width: number;
  height: number;
  /** 原始尺寸与偏移（用于 region attachment 的偏移计算） */
  origWidth: number;
  origHeight: number;
  offsetX: number;
  offsetY: number;
  index: number;
  rotated: boolean;
  rotateDeg: number;
}

export interface AtlasData {
  pages: AtlasPage[];
  regions: Record<string, AtlasRegion>;
  errors: string[];
}

const PAGE_ONLY_KEYS = new Set(['format', 'filter', 'repeat', 'pma', 'scale', 'page']);

function parseNumbers(raw: string): number[] {
  return raw
    .split(',')
    .map((s) => parseFloat(s.trim()))
    .filter((n) => !Number.isNaN(n));
}

function parseRotate(raw: string): { rotated: boolean; rotateDeg: number } {
  const v = raw.trim().toLowerCase();
  if (v === 'true' || v === '90' || v === 'cw') {
    return { rotated: true, rotateDeg: 90 };
  }
  if (v === 'false' || v === '0' || v === 'none') {
    return { rotated: false, rotateDeg: 0 };
  }
  const deg = parseFloat(v);
  return Number.isNaN(deg)
    ? { rotated: false, rotateDeg: 0 }
    : { rotated: Math.abs(deg % 360) !== 0, rotateDeg: deg };
}

interface Block {
  name: string;
  lineNumber: number;
  props: Array<{ key: string; val: string }>;
}

export function parseAtlas(text: string): AtlasData {
  const result: AtlasData = { pages: [], regions: {}, errors: [] };
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);

  // 按「名称行 + 后续属性行」切块，不依赖缩进，兼容 3.x/4.1/4.2
  const blocks: Block[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (line === '') continue;
    const colon = line.indexOf(':');
    if (colon <= 0) {
      blocks.push({ name: line, lineNumber: i + 1, props: [] });
    } else if (blocks.length > 0) {
      blocks[blocks.length - 1].props.push({
        key: line.slice(0, colon).trim().toLowerCase(),
        val: line.slice(colon + 1).trim(),
      });
    }
  }

  let currentPage: AtlasPage | null = null;
  for (const block of blocks) {
    const isPage = block.props.some((p) => PAGE_ONLY_KEYS.has(p.key));

    if (isPage) {
      currentPage = { name: block.name, width: 0, height: 0, format: '', pma: false };
      for (const { key, val } of block.props) {
        if (key === 'size') {
          const [w, h] = parseNumbers(val);
          currentPage.width = w || 0;
          currentPage.height = h || 0;
        } else if (key === 'format') {
          currentPage.format = val;
        } else if (key === 'pma') {
          currentPage.pma = val.toLowerCase() === 'true';
        }
      }
      result.pages.push(currentPage);
      continue;
    }

    if (!currentPage) {
      result.errors.push(`图集在第 ${block.lineNumber} 行出现区域 "${block.name}"，但之前没有贴图页声明`);
      continue;
    }

    const region: AtlasRegion = {
      name: block.name,
      page: currentPage.name,
      x: 0, y: 0, width: 0, height: 0,
      origWidth: 0, origHeight: 0,
      offsetX: 0, offsetY: 0,
      index: -1,
      rotated: false,
      rotateDeg: 0,
    };
    let hasBounds = false;
    for (const { key, val } of block.props) {
      switch (key) {
        case 'xy': {
          const [x, y] = parseNumbers(val);
          region.x = x || 0;
          region.y = y || 0;
          break;
        }
        case 'size': {
          const [w, h] = parseNumbers(val);
          region.width = w || 0;
          region.height = h || 0;
          break;
        }
        case 'bounds': {
          const [x, y, w, h] = parseNumbers(val);
          region.x = x || 0;
          region.y = y || 0;
          region.width = w || 0;
          region.height = h || 0;
          hasBounds = true;
          break;
        }
        case 'orig': {
          const [w, h] = parseNumbers(val);
          region.origWidth = w || 0;
          region.origHeight = h || 0;
          break;
        }
        case 'offset': {
          const [x, y] = parseNumbers(val);
          region.offsetX = x || 0;
          region.offsetY = y || 0;
          break;
        }
        case 'offsets': {
          // Spine 4.2: offsets: offsetX, offsetY, origWidth, origHeight
          const [ox, oy, ow, oh] = parseNumbers(val);
          region.offsetX = ox || 0;
          region.offsetY = oy || 0;
          region.origWidth = ow || 0;
          region.origHeight = oh || 0;
          break;
        }
        case 'index': {
          const idx = parseInt(val, 10);
          region.index = Number.isNaN(idx) ? -1 : idx;
          break;
        }
        case 'rotate': {
          const r = parseRotate(val);
          region.rotated = r.rotated;
          region.rotateDeg = r.rotateDeg;
          break;
        }
      }
    }
    // Spine 4.2: bounds 给出的是未旋转的宽高；rotate:90/270 时图集内实际矩形宽高互换。
    // 3.x/4.1 的 size 已是图集内实际宽高，不需要交换。
    if (hasBounds && region.rotated && Math.abs(region.rotateDeg % 180) === 90) {
      // 无 offsets 时，未旋转的 bounds 尺寸就是原始尺寸（UV 0..1 对应它）
      if (!region.origWidth) region.origWidth = region.width;
      if (!region.origHeight) region.origHeight = region.height;
      const tmp = region.width;
      region.width = region.height;
      region.height = tmp;
    }
    result.regions[region.name] = region;
  }

  if (result.pages.length === 0) {
    result.errors.push('未在图集中找到任何贴图页声明');
  }

  return result;
}
