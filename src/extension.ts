import * as vscode from 'vscode';
import * as path from 'path';
import { SpineBundle, isSpineSkeletonJson, loadSpineBundle, LoadOverrides } from './spineLoader';

interface SpinePreviewDocument extends vscode.CustomDocument {
  uri: vscode.Uri;
}

class SpinePreviewPanel {
  private bundle: SpineBundle | null = null;
  private overrides: LoadOverrides = {};
  private reloadTimer: NodeJS.Timeout | undefined;
  private readonly watcher: vscode.FileSystemWatcher;
  private readonly disposables: vscode.Disposable[] = [];

  constructor(
    readonly document: SpinePreviewDocument,
    readonly panel: vscode.WebviewPanel,
    private readonly context: vscode.ExtensionContext
  ) {
    panel.webview.options = {
      enableScripts: true,
      localResourceRoots: [
        vscode.Uri.file(path.join(context.extensionPath, 'media')),
      ],
    };
    panel.webview.html = this.getHtml();

    panel.webview.onDidReceiveMessage(
      (msg: any) => this.handleMessage(msg),
      undefined,
      this.disposables
    );

    const dir = path.dirname(document.uri.fsPath);
    this.watcher = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(dir, '*')
    );
    this.watcher.onDidChange(() => this.scheduleReload());
    this.watcher.onDidCreate(() => this.scheduleReload());
    this.watcher.onDidDelete(() => this.scheduleReload());
    this.disposables.push(this.watcher);

    panel.onDidDispose(() => this.dispose(), undefined, this.disposables);

    void this.reload();
  }

  private handleMessage(msg: any) {
    if (!msg || typeof msg.type !== 'string') return;
    switch (msg.type) {
      case 'ready':
        if (this.bundle) {
          this.postLoad(this.bundle);
        }
        break;
      case 'selectAtlas':
        void this.pickAtlas();
        break;
      case 'selectTextures':
        void this.pickTextures();
        break;
      case 'error':
        void vscode.window.showWarningMessage(`Spine 预览：${String(msg.message || '')}`);
        break;
    }
  }

  private postLoad(bundle: SpineBundle) {
    void this.panel.webview.postMessage({ type: 'load', bundle });
  }

  async reload() {
    try {
      const bundle = await loadSpineBundle(this.document.uri.fsPath, this.overrides);
      this.bundle = bundle;
      this.postLoad(bundle);
    } catch (e) {
      this.postLoad({
        skeletonPath: this.document.uri.fsPath,
        skeletonData: null,
        atlasPath: null,
        atlas: null,
        textures: {},
        warnings: [],
        errors: [`加载失败：${String(e)}`],
        spineVersion: '未知',
      });
    }
  }

  private scheduleReload() {
    if (this.reloadTimer) clearTimeout(this.reloadTimer);
    this.reloadTimer = setTimeout(() => void this.reload(), 350);
  }

  async pickAtlas() {
    const picked = await vscode.window.showOpenDialog({
      canSelectMany: false,
      filters: { 'Spine 图集': ['atlas', 'txt'], '所有文件': ['*'] },
      title: '选择配套 .atlas 图集文件',
    });
    if (!picked || picked.length === 0) return;
    this.overrides.atlasPath = picked[0].fsPath;
    await this.reload();
  }

  async pickTextures() {
    const picked = await vscode.window.showOpenDialog({
      canSelectMany: true,
      filters: { '贴图文件': ['png', 'jpg', 'jpeg', 'webp'], '所有文件': ['*'] },
      title: '选择配套贴图文件（可多选）',
    });
    if (!picked || picked.length === 0) return;
    this.overrides.texturePaths = picked.map((u) => u.fsPath);
    await this.reload();
  }

  private getHtml(): string {
    const webview = this.panel.webview;
    const media = vscode.Uri.file(path.join(this.context.extensionPath, 'media'));
    const cssUri = webview.asWebviewUri(vscode.Uri.file(path.join(media.fsPath, 'preview.css')));
    const jsUri = webview.asWebviewUri(vscode.Uri.file(path.join(media.fsPath, 'preview.js')));
    let html = '';
    try {
      html = require('fs').readFileSync(path.join(media.fsPath, 'preview.html'), 'utf8');
    } catch (e) {
      html = '<!DOCTYPE html><html><body><p>无法读取预览模板</p></body></html>';
    }
    return html
      .replace(/__CSP_SOURCE__/g, webview.cspSource)
      .replace(/__CSS_URI__/g, cssUri.toString())
      .replace(/__JS_URI__/g, jsUri.toString());
  }

  private dispose() {
    if (this.reloadTimer) clearTimeout(this.reloadTimer);
    while (this.disposables.length) {
      this.disposables.pop()?.dispose();
    }
  }
}

class SpinePreviewEditorProvider implements vscode.CustomReadonlyEditorProvider<SpinePreviewDocument> {
  private readonly panels = new Map<string, SpinePreviewPanel>();
  private activePanel: SpinePreviewPanel | undefined;

  constructor(private readonly context: vscode.ExtensionContext) {}

  getActivePanel(): SpinePreviewPanel | undefined {
    return this.activePanel;
  }

  async openCustomDocument(uri: vscode.Uri): Promise<SpinePreviewDocument> {
    return { uri, dispose: () => {} };
  }

  async resolveCustomEditor(
    document: SpinePreviewDocument,
    webviewPanel: vscode.WebviewPanel
  ): Promise<void> {
    const panel = new SpinePreviewPanel(document, webviewPanel, this.context);
    this.panels.set(document.uri.fsPath, panel);
    webviewPanel.onDidChangeViewState((e) => {
      if (e.webviewPanel.active) this.activePanel = panel;
    });
    webviewPanel.onDidDispose(() => {
      this.panels.delete(document.uri.fsPath);
      if (this.activePanel === panel) this.activePanel = undefined;
    });
    this.activePanel = panel;
  }

  async selectAtlas() {
    if (this.activePanel) await this.activePanel.pickAtlas();
  }

  async selectTextures() {
    if (this.activePanel) await this.activePanel.pickTextures();
  }
}

export function activate(context: vscode.ExtensionContext) {
  const provider = new SpinePreviewEditorProvider(context);
  context.subscriptions.push(
    vscode.window.registerCustomEditorProvider('spinePreview.editor', provider, {
      webviewOptions: { retainContextWhenHidden: true },
      supportsMultipleEditorsPerDocument: false,
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('spinePreview.openPreview', async (uriArg?: vscode.Uri) => {
      const uri = uriArg || vscode.window.activeTextEditor?.document.uri;
      if (!uri) {
        void vscode.window.showInformationMessage('请先选中一个 Spine 骨骼文件（.json / .skel）');
        return;
      }
      const ext = path.extname(uri.fsPath).toLowerCase();
      if (ext !== '.json' && ext !== '.skel') {
        void vscode.window.showWarningMessage('Spine 预览仅支持 .json 或 .skel 骨骼文件');
        return;
      }
      if (ext === '.json') {
        try {
          const bytes = await vscode.workspace.fs.readFile(uri);
          const content = Buffer.from(bytes).toString('utf8');
          if (!isSpineSkeletonJson(content)) {
            void vscode.window.showWarningMessage('该 JSON 不是 Spine 骨骼数据');
            return;
          }
        } catch (e) {
          void vscode.window.showWarningMessage(`无法读取文件：${String(e)}`);
          return;
        }
      }
      await vscode.commands.executeCommand('vscode.openWith', uri, 'spinePreview.editor');
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('spinePreview.selectAtlas', () => provider.selectAtlas()),
    vscode.commands.registerCommand('spinePreview.selectTextures', () => provider.selectTextures())
  );
}

export function deactivate() {}
