import * as vscode from 'vscode';
import * as path from 'path';
import { AtlasData, parseAtlas } from './atlasParser';

export interface SpineBundle {
  skeletonPath: string;
  skeletonData: any;
  atlasPath: string | null;
  atlas: AtlasData | null;
  /** atlas page 文件名 -> data:image/...;base64,... */
  textures: Record<string, string>;
  warnings: string[];
  errors: string[];
  spineVersion: string;
}

export interface LoadOverrides {
  atlasPath?: string;
  texturePaths?: string[];
}

const MAX_TEXTURE_BYTES = 25 * 1024 * 1024;
const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif']);

function dirOf(fsPath: string): string {
  return path.dirname(fsPath);
}

function extOf(fsPath: string): string {
  return path.extname(fsPath).toLowerCase();
}

async function exists(uri: vscode.Uri): Promise<boolean> {
  try {
    await vscode.workspace.fs.stat(uri);
    return true;
  } catch {
    return false;
  }
}

async function readText(uri: vscode.Uri): Promise<string> {
  const bytes = await vscode.workspace.fs.readFile(uri);
  return Buffer.from(bytes).toString('utf8');
}

/**
 * 判断一段文本是否符合 Spine 骨骼 JSON 结构
 */
export function isSpineSkeletonJson(content: string): boolean {
  try {
    const obj = JSON.parse(content);
    if (!obj || typeof obj !== 'object') return false;
    const hasBones = Array.isArray(obj.bones);
    const hasSlots = Array.isArray(obj.slots);
    const hasSkeleton = obj.skeleton && typeof obj.skeleton === 'object';
    const hasAnimations = obj.animations && typeof obj.animations === 'object';
    return hasSkeleton && (hasBones || hasSlots) || (hasBones && hasSlots && !!hasAnimations);
  } catch {
    return false;
  }
}

/**
 * 列出目录直接子项（失败时返回空数组）
 */
async function listDir(dir: string): Promise<{ name: string; fsPath: string }[]> {
  try {
    const entries = await vscode.workspace.fs.readDirectory(vscode.Uri.file(dir));
    return entries.map(([name]) => ({ name, fsPath: path.join(dir, name) }));
  } catch {
    return [];
  }
}

/**
 * 在若干候选目录中查找与 pageName 匹配的图片文件
 */
async function findTextureFile(
  pageName: string,
  searchDirs: string[],
  extraPaths: string[]
): Promise<string | null> {
  const normalized = path.basename(pageName).toLowerCase();
  const stem = normalized.replace(/\.[^.]+$/, '');

  // 1. 用户手动指定的贴图路径优先
  for (const p of extraPaths) {
    const base = path.basename(p).toLowerCase();
    if (base === normalized || base.replace(/\.[^.]+$/, '') === stem) {
      return p;
    }
  }

  const seen = new Set<string>();
  for (const dir of searchDirs) {
    if (seen.has(dir)) continue;
    seen.add(dir);

    // 直接匹配
    const direct = path.join(dir, pageName);
    if (await exists(vscode.Uri.file(direct))) return direct;

    const entries = await listDir(dir);
    for (const entry of entries) {
      const lower = entry.name.toLowerCase();
      if (lower === normalized || lower.replace(/\.[^.]+$/, '') === stem) {
        if (IMAGE_EXT.has(extOf(entry.fsPath))) return entry.fsPath;
      }
    }

    // 一层子目录（常见于 images/ 或 textures/ 目录）
    for (const entry of entries) {
      try {
        const stat = await vscode.workspace.fs.stat(vscode.Uri.file(entry.fsPath));
        if (!(stat.type & vscode.FileType.Directory)) continue;
      } catch {
        continue;
      }
      const subDirect = path.join(entry.fsPath, pageName);
      if (await exists(vscode.Uri.file(subDirect))) return subDirect;
      const subEntries = await listDir(entry.fsPath);
      for (const sub of subEntries) {
        const lower = sub.name.toLowerCase();
        if (lower === normalized || lower.replace(/\.[^.]+$/, '') === stem) {
          if (IMAGE_EXT.has(extOf(sub.fsPath))) return sub.fsPath;
        }
      }
    }
  }
  return null;
}

async function findAtlasFile(
  skeletonPath: string,
  overridePath?: string
): Promise<string | null> {
  const candidates: string[] = [];
  if (overridePath) candidates.push(overridePath);

  const cfg = vscode.workspace.getConfiguration('spinePreview').get<string>('atlasPath', '');
  if (cfg) {
    if (path.isAbsolute(cfg)) {
      candidates.push(cfg);
    } else {
      const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
      if (root) candidates.push(path.join(root, cfg));
    }
  }

  const dir = dirOf(skeletonPath);
  const stem = path.basename(skeletonPath).replace(/\.[^.]+$/, '');
  for (const name of [
    `${stem}.atlas`,
    `${stem}.atlas.txt`,
    `${stem.replace(/\.spine$/i, '')}.atlas`,
    'atlas.atlas',
  ]) {
    candidates.push(path.join(dir, name));
  }

  for (const c of candidates) {
    if (await exists(vscode.Uri.file(c))) return c;
  }

  // 在骨骼文件同目录寻找 .atlas / .atlas.txt
  const entries = await listDir(dir);
  const atlasFiles = entries
    .filter((e) => /\.atlas(\.txt)?$/i.test(e.name))
    .sort((a, b) => {
      const aMatch = path.basename(a.name).toLowerCase().startsWith(stem.toLowerCase()) ? 0 : 1;
      const bMatch = path.basename(b.name).toLowerCase().startsWith(stem.toLowerCase()) ? 0 : 1;
      return aMatch - bMatch;
    });
  if (atlasFiles.length > 0) return atlasFiles[0].fsPath;

  // 向上一级目录查找
  const parent = path.dirname(dir);
  if (parent !== dir) {
    const parentEntries = await listDir(parent);
    const parentAtlas = parentEntries.find((e) => /\.atlas(\.txt)?$/i.test(e.name));
    if (parentAtlas) return parentAtlas.fsPath;
  }

  return null;
}

function detectSpineVersion(data: any): string {
  const raw = data?.skeleton?.spine;
  if (typeof raw === 'string') {
    // 4.x 导出中 spine 可能是 "4.1.23" 或带二进制标记
    const cleaned = raw.replace(/[^0-9.]/g, '');
    return cleaned || raw;
  }
  if (typeof raw === 'number') return String(raw);
  return '未知';
}

/**
 * 加载 Spine 骨骼数据、图集与贴图，打包为 Webview 可直接消费的 JSON
 */
export async function loadSpineBundle(
  skeletonPath: string,
  overrides: LoadOverrides = {}
): Promise<SpineBundle> {
  const bundle: SpineBundle = {
    skeletonPath,
    skeletonData: null,
    atlasPath: null,
    atlas: null,
    textures: {},
    warnings: [],
    errors: [],
    spineVersion: '未知',
  };

  const uri = vscode.Uri.file(skeletonPath);
  let text: string;
  try {
    const bytes = await vscode.workspace.fs.readFile(uri);
    // 检测 gzip 压缩的二进制 .skel
    if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
      bundle.errors.push(
        '检测到 gzip 压缩的二进制 .skel 文件。本插件需要 Spine JSON 格式数据，' +
          '请在 Spine 编辑器中重新导出为 JSON（导出设置勾选 JSON），或使用 Spine 命令行转换为 JSON 后再预览。'
      );
      return bundle;
    }
    text = Buffer.from(bytes).toString('utf8');
    // 二进制 .skel 含大量不可打印字符
    const controlChars = (text.match(/[\u0000-\u0008\u000E-\u001F]/g) || []).length;
    if (controlChars > 0 || !text.trimStart().startsWith('{')) {
      bundle.errors.push(
        '检测到二进制 .skel 文件。本插件目前解析 Spine JSON 格式，' +
          '请在 Spine 编辑器中导出 JSON 版本，或将 .skel 转换为 .json 后打开。'
      );
      return bundle;
    }
  } catch (e) {
    bundle.errors.push(`读取骨骼文件失败：${String(e)}`);
    return bundle;
  }

  try {
    bundle.skeletonData = JSON.parse(text);
  } catch (e) {
    bundle.errors.push(`骨骼 JSON 解析失败：${String(e)}`);
    return bundle;
  }

  if (!isSpineSkeletonJson(text)) {
    bundle.errors.push('该 JSON 不是有效的 Spine 骨骼数据（缺少 skeleton / bones / slots 字段）');
    return bundle;
  }

  bundle.spineVersion = detectSpineVersion(bundle.skeletonData);

  // 图集
  const atlasPath = await findAtlasFile(skeletonPath, overrides.atlasPath);
  if (!atlasPath) {
    bundle.warnings.push('未找到配套 .atlas 图集文件，将以纯色几何形状显示骨骼与附件轮廓');
    return bundle;
  }
  bundle.atlasPath = atlasPath;

  try {
    const atlasText = await readText(vscode.Uri.file(atlasPath));
    bundle.atlas = parseAtlas(atlasText);
    bundle.warnings.push(...bundle.atlas.errors);
  } catch (e) {
    bundle.errors.push(`读取图集失败：${String(e)}`);
    return bundle;
  }

  // 贴图
  const cfgTextureDir = vscode.workspace.getConfiguration('spinePreview').get<string>('textureDir', '');
  const searchDirs = [dirOf(atlasPath), dirOf(skeletonPath)];
  if (cfgTextureDir) {
    searchDirs.unshift(path.isAbsolute(cfgTextureDir)
      ? cfgTextureDir
      : path.join(vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || '', cfgTextureDir));
  }

  const extraTexturePaths = overrides.texturePaths || [];
  const missing: string[] = [];

  for (const page of bundle.atlas.pages) {
    const texturePath = await findTextureFile(page.name, searchDirs, extraTexturePaths);
    if (!texturePath) {
      missing.push(page.name);
      continue;
    }
    try {
      const stat = await vscode.workspace.fs.stat(vscode.Uri.file(texturePath));
      if (stat.size > MAX_TEXTURE_BYTES) {
        bundle.warnings.push(`贴图 ${page.name} 超过 25MB，已跳过加载`);
        continue;
      }
      const bytes = await vscode.workspace.fs.readFile(vscode.Uri.file(texturePath));
      const mime = extOf(texturePath) === '.jpg' || extOf(texturePath) === '.jpeg'
        ? 'image/jpeg'
        : extOf(texturePath) === '.webp'
          ? 'image/webp'
          : extOf(texturePath) === '.gif'
            ? 'image/gif'
            : 'image/png';
      bundle.textures[page.name] = `data:${mime};base64,${Buffer.from(bytes).toString('base64')}`;
    } catch (e) {
      bundle.warnings.push(`读取贴图 ${page.name} 失败：${String(e)}`);
    }
  }

  if (missing.length > 0) {
    bundle.warnings.push(
      `未找到以下贴图：${missing.join('、')}。可使用命令「Spine: 手动关联贴图」指定`
    );
  }

  return bundle;
}
