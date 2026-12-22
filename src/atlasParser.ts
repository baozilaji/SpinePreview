/**
 * Spine .atlas 文本解析器（兼容 3.x / 4.x 图集格式）
 *
 * 格式约定：贴图页文件名与页属性（size/format/filter/repeat）不缩进，
 * 区域名不缩进，区域属性（rotate/xy/size/orig/offset/index）缩进。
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

const PAGE_KEYS = new Set(['size', 'format', 'filter', 'repeat', 'pma', 'scale', 'page']);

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

export function parseAtlas(text: string): AtlasData {
  const result: AtlasData = { pages: [], regions: {}, errors: [] };
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);

  // 预处理：保留原始缩进信息，跳过纯空行
  const entries: Array<{ line: string; indented: boolean }> = [];
  for (const line of lines) {
    if (line.trim() === '') continue;
    entries.push({ line: line.trim(), indented: /^\s/.test(line) });
  }

  // 贴图页文件名后面紧跟不缩进的页属性（如 size: 256, 256）
  const isPageHeaderAt = (index: number): boolean => {
    const next = entries[index + 1];
    if (!next || next.indented || !next.line.includes(':')) return false;
    const key = next.line.slice(0, next.line.indexOf(':')).trim().toLowerCase();
    return PAGE_KEYS.has(key);
  };

  let currentPage: AtlasPage | null = null;
  let currentRegion: AtlasRegion | null = null;

  for (let i = 0; i < entries.length; i++) {
    const { line, indented } = entries[i];
    const colon = line.indexOf(':');
    const key = colon > 0 ? line.slice(0, colon).trim().toLowerCase() : '';
    const val = colon > 0 ? line.slice(colon + 1).trim() : '';

    // 贴图页属性（不缩进）
    if (!indented && colon > 0 && PAGE_KEYS.has(key)) {
      if (currentPage) {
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
      continue;
    }

    // 区域属性（缩进）
    if (colon > 0) {
      if (currentRegion) {
        switch (key) {
          case 'xy': {
            const [x, y] = parseNumbers(val);
            currentRegion.x = x || 0;
            currentRegion.y = y || 0;
            break;
          }
          case 'size': {
            const [w, h] = parseNumbers(val);
            currentRegion.width = w || 0;
            currentRegion.height = h || 0;
            break;
          }
          case 'bounds': {
            const [x, y, w, h] = parseNumbers(val);
            currentRegion.x = x || 0;
            currentRegion.y = y || 0;
            currentRegion.width = w || 0;
            currentRegion.height = h || 0;
            break;
          }
          case 'orig': {
            const [w, h] = parseNumbers(val);
            currentRegion.origWidth = w || 0;
            currentRegion.origHeight = h || 0;
            break;
          }
          case 'offset': {
            const [x, y] = parseNumbers(val);
            currentRegion.offsetX = x || 0;
            currentRegion.offsetY = y || 0;
            break;
          }
          case 'index': {
            const idx = parseInt(val, 10);
            currentRegion.index = Number.isNaN(idx) ? -1 : idx;
            break;
          }
          case 'rotate': {
            const r = parseRotate(val);
            currentRegion.rotated = r.rotated;
            currentRegion.rotateDeg = r.rotateDeg;
            break;
          }
        }
      }
      continue;
    }

    // 名称行：贴图页文件名或区域名
    if (isPageHeaderAt(i)) {
      currentPage = { name: line, width: 0, height: 0, format: '', pma: false };
      currentRegion = null;
      result.pages.push(currentPage);
    } else {
      if (!currentPage) {
        result.errors.push(`图集在第 ${i + 1} 行出现区域 "${line}"，但之前没有贴图页声明`);
        continue;
      }
      currentRegion = {
        name: line,
        page: currentPage.name,
        x: 0,
        y: 0,
        width: 0,
        height: 0,
        origWidth: 0,
        origHeight: 0,
        offsetX: 0,
        offsetY: 0,
        index: -1,
        rotated: false,
        rotateDeg: 0,
      };
      result.regions[line] = currentRegion;
    }
  }

  if (result.pages.length === 0) {
    result.errors.push('未在图集中找到任何贴图页声明');
  }

  return result;
}
