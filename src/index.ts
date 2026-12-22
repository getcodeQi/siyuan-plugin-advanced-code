import {
  confirm,
  getAllEditor,
  getFrontend,
  Plugin,
  showMessage,
  type Protyle,
} from "siyuan";
import { AdvancedCodeEditor } from "./editor";
import { DEFAULT_LANG } from "./languages";
import {
  ACODE_WATCHED_ATTRS,
  ATTR_MARKER,
  ATTR_TABS,
  decodeTabs,
  getBlockAttrs,
  insertBlockMarkdown,
  makeAdvancedCodeMarkdown,
  makeInitialTabs,
  makeNativeCodeMarkdown,
  querySql,
  readAdvancedCodeAttrsFromElement,
  readNativeCodeBlock,
  saveKnownBlockId,
  updateBlockMarkdown,
} from "./siyuan-api";
import type { BlockAttrs, CodeTab } from "./types";
import "./styles.scss";

type ProtyleLike = Protyle & {
  element?: HTMLElement;
  wysiwyg?: { element?: HTMLElement };
  protyle?: {
    block?: { rootID?: string };
    wysiwyg?: { element?: HTMLElement };
  };
  getInstance?: () => Protyle;
};

type BlockIconEvent = CustomEvent<{
  menu: {
    addItem(item: {
      id?: string;
      icon?: string;
      iconHTML?: string;
      label: string;
      click: () => void;
    }): void;
  };
  protyle: ProtyleLike;
  blockElements: HTMLElement[];
}>;

type WsMainEvent = CustomEvent<{
  cmd?: string;
  data?: unknown;
}>;

type SqlBlockRow = {
  id: string;
};

type SqlRootRow = {
  root_id: string;
};

const ICON = `<symbol id="iconAdvancedCode" viewBox="0 0 32 32">
  <path d="M8.6 11.2 3.8 16l4.8 4.8" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>
  <path d="M23.4 11.2 28.2 16l-4.8 4.8" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>
  <path d="m19.3 6.8-6.6 18.4" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"/>
</symbol>`;

export default class AdvancedCodePlugin extends Plugin {
  private readonly mountedByElement = new WeakMap<HTMLElement, AdvancedCodeEditor>();
  private readonly mountedElements = new Set<HTMLElement>();
  private readonly mountingElements = new WeakSet<HTMLElement>();
  private readonly hydratedRootIds = new Map<string, number>();

  private observer?: MutationObserver;
  private scanFrame = 0;
  private lastProtyle?: ProtyleLike;
  private lastBlockElements: HTMLElement[] = [];
  private isMobile = false;

  onload() {
    this.isMobile = ["mobile", "browser-mobile"].includes(getFrontend());
    this.addIcons(ICON);
    this.registerCommands();
    this.registerSlashCommands();
    this.eventBus.on("click-blockicon", this.onBlockIcon);
    this.eventBus.on("click-editorcontent", this.onEditorContent);
    this.eventBus.on("loaded-protyle-static", this.onProtyleLoaded);
    this.eventBus.on("loaded-protyle-dynamic", this.onProtyleLoaded);
    this.eventBus.on("switch-protyle", this.onProtyleLoaded);
    this.eventBus.on("ws-main", this.onWsMain);
    this.startDomObserver();
  }

  onunload() {
    this.eventBus.off("click-blockicon", this.onBlockIcon);
    this.eventBus.off("click-editorcontent", this.onEditorContent);
    this.eventBus.off("loaded-protyle-static", this.onProtyleLoaded);
    this.eventBus.off("loaded-protyle-dynamic", this.onProtyleLoaded);
    this.eventBus.off("switch-protyle", this.onProtyleLoaded);
    this.eventBus.off("ws-main", this.onWsMain);
    this.observer?.disconnect();
    if (this.scanFrame) window.cancelAnimationFrame(this.scanFrame);
    for (const element of Array.from(this.mountedElements)) {
      this.unmountElement(element);
    }
    this.mountedElements.clear();
    this.hydratedRootIds.clear();
    this.lastBlockElements = [];
  }

  async uninstall() {
    try {
      const count = await this.convertAllAdvancedCodeBlocksToNative();
      if (count > 0) showMessage(`Advanced Code uninstall converted ${count} block(s) back to native code.`);
    } catch (err) {
      console.error("Advanced Code uninstall conversion failed:", err);
      showMessage(`Advanced Code uninstall conversion failed: ${String((err as Error).message || err)}`, 6000, "error");
    }
  }

  onLayoutReady() {
    this.scheduleAdvancedCodeScan();
  }

  private readonly onProtyleLoaded = (event: CustomEvent<{ protyle?: ProtyleLike }>) => {
    if (event.detail?.protyle) {
      this.lastProtyle = event.detail.protyle;
    }
    this.scheduleAdvancedCodeScan();
    void this.hydrateProtyleDocument(event.detail?.protyle);
  };

  private readonly onWsMain = (event: Event) => {
    const detail = (event as WsMainEvent).detail;
    if (!detail?.cmd) return;
    if (detail.cmd === "synced" || detail.cmd === "reload") {
      void this.refreshAllMountedEditors();
    }
  };

  private startDomObserver() {
    this.observer = new MutationObserver((mutations) => {
      let needsScan = false;

      for (const mutation of mutations) {
        if (this.isInternalMutation(mutation)) continue;

        if (mutation.type === "attributes" && mutation.target instanceof HTMLElement) {
          const target = mutation.target;
          const existing = this.mountedByElement.get(target);
          if (existing) {
            if (target.getAttribute(ATTR_MARKER) !== "true") {
              this.unmountElement(target);
            } else {
              const domAttrs = readAdvancedCodeAttrsFromElement(target);
              if (domAttrs) {
                existing.applyExternalAttrs(domAttrs);
              }
            }
            continue;
          }
          if (target.dataset.nodeId && target.getAttribute(ATTR_MARKER) === "true") {
            needsScan = true;
          }
          continue;
        }

        if (mutation.type === "childList") {
          for (const node of mutation.addedNodes) {
            if (!(node instanceof HTMLElement)) continue;
            if (node.classList.contains("acode-render-host")) continue;
            if (
              node.getAttribute(ATTR_MARKER) === "true"
              || node.querySelector?.(`[data-node-id][${ATTR_MARKER}="true"]`)
            ) {
              needsScan = true;
              break;
            }
          }
          if (!needsScan) {
            for (const node of mutation.removedNodes) {
              if (!(node instanceof HTMLElement)) continue;
              if (node.classList.contains("acode-render-host")) {
                needsScan = true;
                break;
              }
              if (this.mountedElements.size > 0 && (this.mountedByElement.has(node) || node.querySelector?.(".acode-render-host"))) {
                needsScan = true;
                break;
              }
            }
          }
        }
      }

      if (needsScan) {
        this.scheduleAdvancedCodeScan();
      }
    });

    this.observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: [...ACODE_WATCHED_ATTRS],
    });

    window.setTimeout(() => this.scheduleAdvancedCodeScan(), 250);
  }

  private isInternalMutation(mutation: MutationRecord) {
    const target = mutation.target instanceof Element ? mutation.target : mutation.target.parentElement;
    if (!target) return true;
    if (target.closest(".acode-render-host")) return true;

    if (mutation.type === "childList") {
      const added = Array.from(mutation.addedNodes);
      const removed = Array.from(mutation.removedNodes);
      const allInternal = [...added, ...removed].every(
        (node) => node instanceof HTMLElement && node.classList.contains("acode-render-host"),
      );
      if (allInternal && (added.length > 0 || removed.length > 0)) return true;
    }

    return false;
  }

  private scheduleAdvancedCodeScan() {
    if (this.scanFrame) return;
    this.scanFrame = window.requestAnimationFrame(() => {
      this.scanFrame = 0;
      this.scanAdvancedCodeBlocks();
    });
  }

  private scanAdvancedCodeBlocks() {
    this.cleanupUnmountedEditors();
    const markedElements = document.querySelectorAll<HTMLElement>(`[data-node-id][${ATTR_MARKER}="true"]`);
    markedElements.forEach((element) => {
      void this.mountAdvancedCodeElement(element);
    });
  }

  private cleanupUnmountedEditors() {
    for (const element of Array.from(this.mountedElements)) {
      const host = element.querySelector<HTMLElement>(":scope > .acode-render-host");
      if (!element.isConnected || element.getAttribute(ATTR_MARKER) !== "true" || !host) {
        this.unmountElement(element);
      }
    }
  }

  private unmountElement(element: HTMLElement) {
    const editor = this.mountedByElement.get(element);
    if (editor) {
      editor.destroy();
      this.mountedByElement.delete(element);
    }
    this.mountedElements.delete(element);
  }

  private async refreshAllMountedEditors() {
    const byBlockId = new Map<string, AdvancedCodeEditor[]>();
    for (const element of this.mountedElements) {
      if (!element.isConnected) continue;
      const editor = this.mountedByElement.get(element);
      if (!editor) continue;
      const list = byBlockId.get(editor.blockId) || [];
      list.push(editor);
      byBlockId.set(editor.blockId, list);
    }

    for (const [blockId, editors] of byBlockId) {
      try {
        const attrs = await getBlockAttrs(blockId);
        if (attrs[ATTR_MARKER] !== "true") continue;
        for (const editor of editors) {
          editor.applyExternalAttrs(attrs);
        }
      } catch {
        // Ignore transient fetch errors during reload/sync.
      }
    }
  }

  private async hydrateProtyleDocument(protyle?: ProtyleLike) {
    const targetProtyle = protyle || this.getActiveProtyle();
    const root = this.getEditorRoot(targetProtyle);
    const rootId = targetProtyle?.protyle?.block?.rootID || (await this.getActiveDocumentId());
    if (!rootId || !root) return;

    const now = performance.now();
    const last = this.hydratedRootIds.get(rootId) || 0;
    if (now - last < 3000) return;
    this.hydratedRootIds.set(rootId, now);

    try {
      const rows = await this.getDocumentAdvancedCodeBlocks(rootId);
      if (rows.length === 0) return;
      const ids = new Set(rows.map((row) => row.id));
      root.querySelectorAll<HTMLElement>("[data-node-id]").forEach((element) => {
        const blockId = element.dataset.nodeId || "";
        if (ids.has(blockId)) {
          void this.mountAdvancedCodeElement(element);
        }
      });
    } catch {
      // Ignore SQL errors while document is loading.
    }
  }

  private readonly handleEditorPersistSuccess = (
    blockId: string,
    attrs: BlockAttrs,
    source: AdvancedCodeEditor,
  ) => {
    for (const element of this.mountedElements) {
      if (!element.isConnected) continue;
      const editor = this.mountedByElement.get(element);
      if (editor && editor !== source && editor.blockId === blockId) {
        editor.applyExternalAttrs(attrs);
      }
    }
  };

  private async mountAdvancedCodeElement(element: HTMLElement) {
    const blockId = element.dataset.nodeId || "";
    if (!blockId) return;
    if (this.mountedByElement.has(element) || this.mountingElements.has(element)) return;

    this.mountingElements.add(element);
    try {
      const domAttrs = readAdvancedCodeAttrsFromElement(element);
      const attrs = domAttrs || (await getBlockAttrs(blockId));
      if (!element.isConnected || attrs[ATTR_MARKER] !== "true") return;
      if (this.mountedByElement.has(element)) return;

      // Remove any stale host left over from an interrupted lifecycle.
      element.querySelectorAll(":scope > .acode-render-host").forEach((stale) => stale.remove());

      const mount = document.createElement("div");
      mount.className = "acode-render-host";
      mount.setAttribute("contenteditable", "false");

      element.classList.add("acode-block-mounted");
      element.dataset.advancedCodeMounted = "true";
      element.appendChild(mount);

      const editor = new AdvancedCodeEditor({
        blockId,
        attrs,
        host: mount,
        onNativeConversion: async (id, tabs) => this.convertAdvancedCodeBlockToNative(id, tabs),
        onPersistSuccess: this.handleEditorPersistSuccess,
      });

      this.mountedByElement.set(element, editor);
      this.mountedElements.add(element);
    } catch (err) {
      console.error("Render Advanced Code failed:", err);
    } finally {
      this.mountingElements.delete(element);
    }
  }

  private async flushEditorsForBlock(blockId: string) {
    const tasks: Promise<void>[] = [];
    for (const element of this.mountedElements) {
      const editor = this.mountedByElement.get(element);
      if (editor && editor.blockId === blockId) {
        tasks.push(editor.flushPersist());
      }
    }
    if (tasks.length > 0) {
      await Promise.all(tasks);
    }
  }

  private unmountEditorsForBlock(blockId: string) {
    for (const element of Array.from(this.mountedElements)) {
      const editor = this.mountedByElement.get(element);
      if (editor && editor.blockId === blockId) {
        this.unmountElement(element);
      }
    }
  }

  private registerCommands() {
    this.addCommand({
      langKey: "Convert selected native code block to Advanced Code",
      langText: "Convert selected native code block to Advanced Code",
      hotkey: "",
      callback: () => void this.convertCurrentSelectionToAdvancedCode(),
    });
    this.addCommand({
      langKey: "Convert selected Advanced Code block to native code",
      langText: "Convert selected Advanced Code block to native code",
      hotkey: "",
      callback: () => void this.convertCurrentSelectionToNativeCode(),
    });
    this.addCommand({
      langKey: "Batch convert current document native code blocks to Advanced Code",
      langText: "Batch convert current document native code blocks to Advanced Code",
      hotkey: "",
      callback: () => void this.batchConvertDocumentNativeCodeBlocks(),
    });
    this.addCommand({
      langKey: "Batch convert current document Advanced Code blocks to native code",
      langText: "Batch convert current document Advanced Code blocks to native code",
      hotkey: "",
      callback: () => void this.batchConvertDocumentAdvancedCodeBlocks(),
    });
  }

  private registerSlashCommands() {
    this.protyleSlash = [
      {
        id: "insertAdvancedCode",
        filter: ["advanced code", "高级代码块", "多标签代码块", "acode"],
        html: `<div class="b3-list-item__first"><span class="b3-list-item__text">Advanced Code</span><span class="b3-list-item__meta">CodeMirror</span></div>`,
        callback: (protyle: Protyle, nodeElement: HTMLElement) => {
          this.lastProtyle = protyle as ProtyleLike;
          const blockId = nodeElement.dataset.nodeId || nodeElement.closest<HTMLElement>("[data-node-id]")?.dataset.nodeId;
          if (!blockId) {
            showMessage("Cannot locate the current block.", 4000, "error");
            return;
          }
          void this.convertBlockToAdvancedCode(blockId, "", DEFAULT_LANG);
        },
      },
    ];
  }

  private readonly onEditorContent = (event: CustomEvent<{ protyle: ProtyleLike; event?: Event }>) => {
    this.lastProtyle = event.detail.protyle;
    const target = event.detail.event?.target;
    const element = target instanceof Element ? target.closest<HTMLElement>("[data-node-id]") : undefined;
    this.lastBlockElements = element ? [element] : [];
  };

  private readonly onBlockIcon = (event: Event) => {
    const { detail } = event as BlockIconEvent;
    this.lastProtyle = detail.protyle;
    const blockElements = detail.blockElements || [];
    this.lastBlockElements = blockElements;
    const first = blockElements[0];
    const isNative = first ? this.isNativeCodeElement(first) : false;
    const isAdvanced = first ? this.isAdvancedCodeElement(first) : false;

    if (isNative) {
      detail.menu.addItem({
        id: "advanced-code-convert-native",
        icon: "iconAdvancedCode",
        label: "转换为 Advanced Code",
        click: () => void this.convertElementsToAdvancedCode(blockElements),
      });
    }

    if (isAdvanced) {
      detail.menu.addItem({
        id: "advanced-code-convert-back",
        icon: "iconCode",
        label: "转回原生代码块",
        click: () => void this.convertElementsToNativeCode(blockElements),
      });
    }

    detail.menu.addItem({
      id: "advanced-code-batch-native",
      icon: "iconAdvancedCode",
      label: "批量转换整个文档原生代码块",
      click: () => void this.batchConvertDocumentNativeCodeBlocks(),
    });
    detail.menu.addItem({
      id: "advanced-code-batch-advanced",
      icon: "iconCode",
      label: "批量转回整个文档 Advanced Code",
      click: () => void this.batchConvertDocumentAdvancedCodeBlocks(),
    });
  };

  private getActiveProtyle(): ProtyleLike | undefined {
    if (this.lastProtyle) return this.lastProtyle;
    const editors = getAllEditor();
    return editors[0] as ProtyleLike | undefined;
  }

  private getActiveBlockElements() {
    const protyle = this.getActiveProtyle();
    const root = this.getEditorRoot(protyle);
    const cached = this.lastBlockElements.filter((element) => element.isConnected);
    if (cached.length > 0) return cached;

    const selection = window.getSelection();
    const node = selection?.anchorNode;
    const element = (node instanceof HTMLElement ? node : node?.parentElement)?.closest<HTMLElement>("[data-node-id]");
    if (element) return [element];

    if (!root) return [];
    const selected = Array.from(root.querySelectorAll<HTMLElement>(".protyle-wysiwyg--select[data-node-id]"));
    if (selected.length > 0) return selected;

    const focused = document.activeElement?.closest<HTMLElement>("[data-node-id]");
    return focused ? [focused] : [];
  }

  private getEditorRoot(protyle?: ProtyleLike) {
    return protyle?.protyle?.wysiwyg?.element
      || protyle?.wysiwyg?.element
      || protyle?.element?.querySelector<HTMLElement>(".protyle-wysiwyg");
  }

  private isNativeCodeElement(element: HTMLElement) {
    return element.dataset.type === "NodeCodeBlock" || element.classList.contains("code-block");
  }

  private isAdvancedCodeElement(element: HTMLElement) {
    return element.getAttribute(ATTR_MARKER) === "true";
  }

  private async convertCurrentSelectionToAdvancedCode() {
    const elements = this.getActiveBlockElements();
    if (elements.length === 0) {
      showMessage("Select a native code block first.", 4000, "error");
      return;
    }
    await this.convertElementsToAdvancedCode(elements);
  }

  private async convertCurrentSelectionToNativeCode() {
    const elements = this.getActiveBlockElements();
    if (elements.length === 0) {
      showMessage("Select an Advanced Code block first.", 4000, "error");
      return;
    }
    await this.convertElementsToNativeCode(elements);
  }

  private async batchConvertDocumentNativeCodeBlocks() {
    const rootId = await this.getActiveDocumentId();
    if (!rootId) {
      showMessage("Cannot locate the current document.", 4000, "error");
      return;
    }
    const rows = await this.getDocumentNativeCodeBlocks(rootId);
    if (rows.length === 0) {
      showMessage("No native code blocks found in the current document.");
      return;
    }
    confirm("Advanced Code", `Convert ${rows.length} native code block(s) in the current document to Advanced Code?`, () => {
      void this.convertNativeCodeRowsToAdvancedCode(rows);
    });
  }

  private async batchConvertDocumentAdvancedCodeBlocks() {
    const rootId = await this.getActiveDocumentId();
    if (!rootId) {
      showMessage("Cannot locate the current document.", 4000, "error");
      return;
    }
    const rows = await this.getDocumentAdvancedCodeBlocks(rootId);
    if (rows.length === 0) {
      showMessage("No Advanced Code blocks found in the current document.");
      return;
    }
    confirm("Advanced Code", `Convert ${rows.length} Advanced Code block(s) in the current document back to native code?`, () => {
      void this.convertAdvancedCodeRowsToNativeCode(rows);
    });
  }

  private async convertElementsToAdvancedCode(elements: HTMLElement[]) {
    let converted = 0;
    for (const element of elements) {
      const id = element.dataset.nodeId;
      if (!id || !this.isNativeCodeElement(element)) continue;
      const native = await readNativeCodeBlock(id);
      if (!native.isCodeBlock) continue;
      await this.convertBlockToAdvancedCode(id, native.code, native.lang);
      converted += 1;
    }
    showMessage(`Converted ${converted} native code block(s) to Advanced Code.`);
  }

  private async convertElementsToNativeCode(elements: HTMLElement[]) {
    let converted = 0;
    for (const element of elements) {
      const id = element.dataset.nodeId;
      if (!id || !this.isAdvancedCodeElement(element)) continue;
      await this.convertAdvancedCodeBlockToNative(id);
      converted += 1;
    }
    showMessage(`Converted ${converted} Advanced Code block(s) to native code.`);
  }

  private async convertNativeCodeRowsToAdvancedCode(rows: SqlBlockRow[]) {
    let converted = 0;
    for (const row of rows) {
      if (!row.id) continue;
      const native = await readNativeCodeBlock(row.id);
      if (!native.isCodeBlock) continue;
      await this.convertBlockToAdvancedCode(row.id, native.code, native.lang);
      converted += 1;
    }
    showMessage(`Converted ${converted} native code block(s) in the current document to Advanced Code.`);
  }

  private async convertAdvancedCodeRowsToNativeCode(rows: SqlBlockRow[]) {
    let converted = 0;
    for (const row of rows) {
      if (!row.id) continue;
      await this.convertAdvancedCodeBlockToNative(row.id);
      converted += 1;
    }
    showMessage(`Converted ${converted} Advanced Code block(s) in the current document to native code.`);
  }

  private async convertBlockToAdvancedCode(blockId: string, code: string, lang: string) {
    let existingAttrs: BlockAttrs | undefined;
    try {
      existingAttrs = await getBlockAttrs(blockId);
    } catch {
      existingAttrs = undefined;
    }
    const tabs = makeInitialTabs(code, lang);
    await updateBlockMarkdown(blockId, makeAdvancedCodeMarkdown(tabs, tabs[0].id, existingAttrs));
    await saveKnownBlockId(this, blockId);
  }

  private async convertAdvancedCodeBlockToNative(blockId: string, knownTabs?: CodeTab[]) {
    await this.flushEditorsForBlock(blockId);
    const attrs = await getBlockAttrs(blockId);
    const tabs = knownTabs || decodeTabs(attrs[ATTR_TABS]);
    const normalizedTabs = tabs.length > 0 ? tabs : makeInitialTabs("", DEFAULT_LANG);

    this.unmountEditorsForBlock(blockId);
    await updateBlockMarkdown(blockId, makeNativeCodeMarkdown(normalizedTabs[0]));

    let previousId = blockId;
    for (const tab of normalizedTabs.slice(1)) {
      const result = await insertBlockMarkdown(makeNativeCodeMarkdown(tab), previousId);
      previousId = result[0]?.doOperations?.[0]?.id || previousId;
    }
  }

  private async getActiveDocumentId() {
    const visibleBlockId = this.getVisibleEditorBlockId();
    if (visibleBlockId) {
      const rootId = await this.getRootIdForBlock(visibleBlockId);
      if (rootId) return rootId;
    }

    const protyle = this.getActiveProtyle();
    const rootId = protyle?.protyle?.block?.rootID;
    if (rootId) return rootId;

    const candidates = [
      ...this.getActiveBlockElements(),
      ...(this.getEditorRoot(protyle) ? Array.from(this.getEditorRoot(protyle)!.querySelectorAll<HTMLElement>("[data-node-id]")).slice(0, 1) : []),
    ];
    const blockId = candidates.find((element) => element.dataset.nodeId)?.dataset.nodeId;
    if (!blockId) return undefined;

    return this.getRootIdForBlock(blockId);
  }

  private getVisibleEditorBlockId() {
    const focusedBlock = document.activeElement?.closest<HTMLElement>("[data-node-id]");
    if (focusedBlock && this.isElementVisible(focusedBlock)) return focusedBlock.dataset.nodeId;

    const selection = window.getSelection();
    const anchorElement = selection?.anchorNode instanceof HTMLElement ? selection.anchorNode : selection?.anchorNode?.parentElement;
    const selectionBlock = anchorElement?.closest<HTMLElement>("[data-node-id]");
    if (selectionBlock && this.isElementVisible(selectionBlock)) return selectionBlock.dataset.nodeId;

    const selectedBlock = Array.from(document.querySelectorAll<HTMLElement>(".protyle-wysiwyg--select[data-node-id]"))
      .find((element) => this.isElementVisible(element));
    if (selectedBlock?.dataset.nodeId) return selectedBlock.dataset.nodeId;

    const visibleEditor = Array.from(document.querySelectorAll<HTMLElement>(".protyle-wysiwyg"))
      .find((element) => this.isElementVisible(element));
    return visibleEditor?.querySelector<HTMLElement>("[data-node-id]")?.dataset.nodeId;
  }

  private isElementVisible(element: HTMLElement) {
    const rect = element.getBoundingClientRect();
    return rect.width > 0
      && rect.height > 0
      && rect.bottom >= 0
      && rect.right >= 0
      && rect.top <= window.innerHeight
      && rect.left <= window.innerWidth
      && getComputedStyle(element).visibility !== "hidden"
      && getComputedStyle(element).display !== "none";
  }

  private async getRootIdForBlock(blockId: string) {
    const rows = await querySql<SqlRootRow>(
      `select root_id from blocks where id = '${this.escapeSql(blockId)}' limit 1`,
    );
    return rows[0]?.root_id || undefined;
  }

  private async getDocumentNativeCodeBlocks(rootId: string) {
    return querySql<SqlBlockRow>(
      `select id from blocks where root_id = '${this.escapeSql(rootId)}' and type = 'c' order by sort, id`,
    );
  }

  private async getDocumentAdvancedCodeBlocks(rootId: string) {
    return querySql<SqlBlockRow>(
      `select id from blocks where root_id = '${this.escapeSql(rootId)}' and ial like '%${ATTR_MARKER}="true"%' order by sort, id`,
    );
  }

  private escapeSql(value: string) {
    return value.replaceAll("'", "''");
  }

  private async convertAllAdvancedCodeBlocksToNative() {
    const rows = await querySql<SqlBlockRow>(
      `select id from blocks where ial like '%${ATTR_MARKER}="true"%' order by created`,
    );
    let count = 0;
    for (const row of rows) {
      await this.convertAdvancedCodeBlockToNative(row.id);
      count += 1;
    }
    return count;
  }
}
