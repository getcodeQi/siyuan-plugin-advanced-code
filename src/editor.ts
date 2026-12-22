import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { showMessage } from "siyuan";
import {
  DEFAULT_LANG,
  getCodeMirrorBaseExtensions,
  getLanguageExtension,
  getLanguageLabel,
  getLanguageSelectOptions,
  languageCompartment,
  normalizeLanguageId,
} from "./languages";
import {
  ATTR_ACTIVE_TAB,
  ATTR_COLLAPSED,
  ATTR_TABS,
  attrsFromTabs,
  decodeBlockTitle,
  decodeTabsStrict,
  getAttrsSignature,
  getBlockAttrs,
  insertBlockMarkdown,
  makeNativeCodeMarkdown,
  makeTab,
  sanitizeSingleLine,
  setBlockAttrs,
} from "./siyuan-api";
import type { BlockAttrs, CodeTab } from "./types";

type AdvancedCodeEditorOptions = {
  blockId: string;
  attrs: BlockAttrs;
  host: HTMLElement;
  onNativeConversion?: (blockId: string, tabs: CodeTab[]) => Promise<void>;
  onPersistSuccess?: (blockId: string, attrs: BlockAttrs, source: AdvancedCodeEditor) => void;
};

const SVG_CHEVRON = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6l4 4 4-4"/></svg>`;
const SVG_CODE_BADGE = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M5.5 4.5 2 8l3.5 3.5"/><path d="M10.5 4.5 14 8l-3.5 3.5"/><path d="m9.2 3.2-2.4 9.6"/></svg>`;
const SVG_COPY = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="5.5" y="5.5" width="8" height="8" rx="1.6"/><path d="M3.5 10.5h-.8A1.2 1.2 0 0 1 1.5 9.3V2.7a1.2 1.2 0 0 1 1.2-1.2h6.6a1.2 1.2 0 0 1 1.2 1.2v.8"/></svg>`;
const SVG_CHECK = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3.2 8.4 6.5 11.7 13 4.5"/></svg>`;
const SVG_ADD = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M8 3.2v9.6M3.2 8h9.6"/></svg>`;
const SVG_TRASH = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 4.2h11"/><path d="M6 4.2V2.8a.8.8 0 0 1 .8-.8h2.4a.8.8 0 0 1 .8.8v1.4"/><path d="M4.2 4.2l.6 8.6a1.2 1.2 0 0 0 1.2 1.1h4a1.2 1.2 0 0 0 1.2-1.1l.6-8.6"/></svg>`;
const SVG_NATIVE = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M4.8 5.2 2 8l2.8 2.8"/><path d="M11.2 5.2 14 8l-2.8 2.8"/><path d="m9.4 3.5-2.8 9"/></svg>`;

async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to execCommand fallback.
    }
  }

  try {
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.setAttribute("readonly", "true");
    textarea.style.position = "fixed";
    textarea.style.top = "-9999px";
    textarea.style.left = "-9999px";
    textarea.style.opacity = "0";
    document.body.appendChild(textarea);
    textarea.focus();
    textarea.select();
    const ok = document.execCommand("copy");
    textarea.remove();
    return ok;
  } catch {
    return false;
  }
}

export class AdvancedCodeEditor {
  readonly blockId: string;
  private readonly host: HTMLElement;
  private readonly onNativeConversion?: (blockId: string, tabs: CodeTab[]) => Promise<void>;
  private readonly onPersistSuccess?: (blockId: string, attrs: BlockAttrs, source: AdvancedCodeEditor) => void;

  private tabs: CodeTab[];
  private activeTabId: string;
  private blockTitle: string;
  private collapsed: boolean;
  private decodeError?: string;

  private editorView?: EditorView;
  private shellEl!: HTMLDivElement;
  private collapseBtnEl!: HTMLButtonElement;
  private titleInputEl!: HTMLInputElement;
  private metaEl!: HTMLSpanElement;
  private langSelectEl!: HTMLSelectElement;
  private copyBtnEl!: HTMLButtonElement;
  private addTabBtnEl!: HTMLButtonElement;
  private deleteTabBtnEl!: HTMLButtonElement;
  private convertBtnEl!: HTMLButtonElement;
  private tabsRowEl!: HTMLDivElement;
  private tabsEl!: HTMLDivElement;
  private tabTitleInputEl!: HTMLInputElement;
  private editorHostEl!: HTMLDivElement;
  private errorBannerEl?: HTMLDivElement;

  private persistTimer = 0;
  private copyResetTimer = 0;
  private dirty = false;
  private persistInFlight: Promise<void> | null = null;
  private persistQueued = false;
  private lastSavedSignature: string;
  private suppressDocChange = false;
  private destroyed = false;

  constructor(options: AdvancedCodeEditorOptions) {
    this.blockId = options.blockId;
    this.host = options.host;
    this.onNativeConversion = options.onNativeConversion;
    this.onPersistSuccess = options.onPersistSuccess;

    const decoded = decodeTabsStrict(options.attrs[ATTR_TABS]);
    this.tabs = decoded.tabs;
    this.decodeError = decoded.error;
    this.activeTabId = options.attrs[ATTR_ACTIVE_TAB] || this.tabs[0].id;
    this.blockTitle = decodeBlockTitle(options.attrs, this.tabs);
    this.collapsed = options.attrs[ATTR_COLLAPSED] === "true";
    if (!this.tabs.some((tab) => tab.id === this.activeTabId)) {
      this.activeTabId = this.tabs[0].id;
    }
    this.lastSavedSignature = getAttrsSignature(options.attrs);

    window.addEventListener("beforeunload", this.handleBeforeUnload);
    document.addEventListener("visibilitychange", this.handleVisibilityChange);

    this.buildShell();
    this.syncUiFromState(true);
  }

  destroy() {
    if (this.destroyed) return;
    if (this.dirty && !this.decodeError) {
      void this.flushPersist();
    }
    this.destroyed = true;
    window.clearTimeout(this.persistTimer);
    window.clearTimeout(this.copyResetTimer);
    window.removeEventListener("beforeunload", this.handleBeforeUnload);
    document.removeEventListener("visibilitychange", this.handleVisibilityChange);

    this.editorView?.destroy();
    this.editorView = undefined;

    const block = this.host.parentElement;
    if (block) {
      block.classList.remove("acode-block-mounted");
      delete block.dataset.advancedCodeMounted;
    }
    this.host.remove();
  }

  async flushPersist(): Promise<void> {
    window.clearTimeout(this.persistTimer);
    this.persistTimer = 0;
    if (this.decodeError) return;
    if (this.dirty) {
      await this.persist();
    } else if (this.persistInFlight) {
      await this.persistInFlight;
    }
  }

  applyExternalAttrs(attrs: BlockAttrs) {
    if (this.destroyed) return;
    const incomingSig = getAttrsSignature(attrs);
    if (incomingSig === this.lastSavedSignature) return;
    if (this.dirty || this.persistInFlight) return;

    const decoded = decodeTabsStrict(attrs[ATTR_TABS]);
    if (decoded.error) return;

    this.decodeError = undefined;
    this.tabs = decoded.tabs;
    const nextActiveId = attrs[ATTR_ACTIVE_TAB] || this.tabs[0].id;
    this.activeTabId = this.tabs.some((tab) => tab.id === nextActiveId) ? nextActiveId : this.tabs[0].id;
    this.blockTitle = decodeBlockTitle(attrs, this.tabs);
    this.collapsed = attrs[ATTR_COLLAPSED] === "true";
    this.lastSavedSignature = incomingSig;

    this.syncUiFromState(false);
  }

  private get activeTab() {
    return this.tabs.find((tab) => tab.id === this.activeTabId) || this.tabs[0];
  }

  private readonly handleBeforeUnload = () => {
    if (this.dirty && !this.decodeError) {
      void this.flushPersist();
    }
  };

  private readonly handleVisibilityChange = () => {
    if (document.visibilityState === "hidden" && this.dirty && !this.decodeError) {
      void this.flushPersist();
    }
  };

  private schedulePersist() {
    if (this.decodeError) return;
    this.dirty = true;
    window.clearTimeout(this.persistTimer);
    this.persistTimer = window.setTimeout(() => {
      this.persistTimer = 0;
      void this.persist();
    }, 300);
  }

  private buildShell() {
    this.host.classList.add("acode-render-host");
    this.host.setAttribute("contenteditable", "false");
    this.host.replaceChildren();

    this.shellEl = document.createElement("div");
    this.shellEl.className = "acode-shell";

    const stopEvents = [
      "beforeinput",
      "input",
      "paste",
      "cut",
      "keydown",
      "keyup",
      "compositionstart",
      "compositionupdate",
      "compositionend",
      "pointerdown",
      "mousedown",
    ];
    for (const eventName of stopEvents) {
      this.shellEl.addEventListener(eventName, (event) => event.stopPropagation());
    }

    this.shellEl.addEventListener("focusout", (event) => {
      const nextTarget = event.relatedTarget as Node | null;
      if (this.dirty && (!nextTarget || !this.shellEl.contains(nextTarget))) {
        void this.flushPersist();
      }
    });

    const header = document.createElement("div");
    header.className = "acode-header";

    this.collapseBtnEl = this.svgButton(SVG_CHEVRON, "折叠/展开代码块", () => this.toggleCollapsed());
    this.collapseBtnEl.classList.add("acode-collapse-button");

    const titleIcon = document.createElement("span");
    titleIcon.className = "acode-title-icon";
    titleIcon.innerHTML = SVG_CODE_BADGE;

    this.titleInputEl = document.createElement("input");
    this.titleInputEl.className = "acode-title-input";
    this.titleInputEl.placeholder = "代码块标题";
    this.titleInputEl.spellcheck = false;
    this.titleInputEl.addEventListener("input", () => {
      this.blockTitle = sanitizeSingleLine(this.titleInputEl.value) || getLanguageLabel(this.activeTab.lang);
      this.schedulePersist();
    });

    const titleArea = document.createElement("div");
    titleArea.className = "acode-title-area";
    titleArea.append(titleIcon, this.titleInputEl);

    this.metaEl = document.createElement("span");
    this.metaEl.className = "acode-meta";

    this.langSelectEl = document.createElement("select");
    this.langSelectEl.className = "acode-lang-select";
    this.langSelectEl.title = "代码语言";
    this.langSelectEl.addEventListener("change", () => {
      const previousLang = this.activeTab.lang;
      const nextLang = normalizeLanguageId(this.langSelectEl.value || DEFAULT_LANG);
      this.activeTab.lang = nextLang;
      if (!this.activeTab.label || this.activeTab.label === getLanguageLabel(previousLang)) {
        this.activeTab.label = getLanguageLabel(nextLang);
        this.tabTitleInputEl.value = this.activeTab.label;
        this.updateActiveTabButton(this.activeTab.label);
      }
      if (this.editorView) {
        this.editorView.dispatch({
          effects: languageCompartment.reconfigure(getLanguageExtension(nextLang)),
        });
      }
      this.schedulePersist();
    });

    this.copyBtnEl = this.svgButton(SVG_COPY, "复制代码", () => void this.copyActiveCode());
    this.copyBtnEl.classList.add("acode-copy-button");

    this.addTabBtnEl = this.svgButton(SVG_ADD, "新建标签页", () => this.addTab());
    this.deleteTabBtnEl = this.svgButton(SVG_TRASH, "删除当前标签页", () => this.removeActiveTab());
    this.deleteTabBtnEl.classList.add("acode-danger-button");
    this.convertBtnEl = this.svgButton(SVG_NATIVE, "转回原生代码块", () => void this.convertToNative());

    const actions = document.createElement("div");
    actions.className = "acode-actions";
    actions.append(
      this.copyBtnEl,
      this.addTabBtnEl,
      this.deleteTabBtnEl,
      this.convertBtnEl,
    );

    header.append(this.collapseBtnEl, titleArea, this.metaEl, this.langSelectEl, actions);

    this.tabsEl = document.createElement("div");
    this.tabsEl.className = "acode-tabs";

    this.tabTitleInputEl = document.createElement("input");
    this.tabTitleInputEl.className = "acode-tab-title-input";
    this.tabTitleInputEl.placeholder = "标签名称";
    this.tabTitleInputEl.spellcheck = false;
    this.tabTitleInputEl.addEventListener("input", () => {
      const label = sanitizeSingleLine(this.tabTitleInputEl.value) || getLanguageLabel(this.activeTab.lang);
      this.activeTab.label = label;
      this.updateActiveTabButton(label);
      this.schedulePersist();
    });

    this.tabsRowEl = document.createElement("div");
    this.tabsRowEl.className = "acode-tabs-row";
    this.tabsRowEl.append(this.tabsEl, this.tabTitleInputEl);

    this.editorHostEl = document.createElement("div");
    this.editorHostEl.className = "acode-editor-host";

    this.shellEl.append(header, this.tabsRowEl, this.editorHostEl);
    this.host.append(this.shellEl);
  }

  private syncUiFromState(initial: boolean) {
    this.shellEl.classList.toggle("acode-shell-collapsed", this.collapsed);
    this.collapseBtnEl.setAttribute("aria-expanded", String(!this.collapsed));
    this.collapseBtnEl.title = this.collapsed ? "展开代码块" : "折叠代码块";

    if (document.activeElement !== this.titleInputEl) {
      this.titleInputEl.value = this.blockTitle;
    }

    this.metaEl.textContent = this.tabs.length === 1
      ? getLanguageLabel(this.activeTab.lang)
      : `${this.tabs.length} tabs`;

    this.syncLangSelectOptions();

    this.deleteTabBtnEl.disabled = this.tabs.length <= 1;
    this.deleteTabBtnEl.title = this.tabs.length <= 1 ? "至少保留一个标签页" : "删除当前标签页";

    this.renderTabs();

    if (document.activeElement !== this.tabTitleInputEl) {
      this.tabTitleInputEl.value = this.activeTab.label;
    }

    this.syncErrorBanner();

    if (this.collapsed) return;

    if (!this.editorView) {
      this.mountCodeMirror();
    } else if (!initial) {
      this.syncEditorViewWithActiveTab();
    }
  }

  private syncErrorBanner() {
    if (this.decodeError) {
      if (!this.errorBannerEl) {
        this.errorBannerEl = document.createElement("div");
        this.errorBannerEl.className = "acode-error-banner";
        const msg = document.createElement("span");
        msg.textContent = "检测到数据解码异常，已暂停自动保存以防止覆盖原始数据。";
        const retryBtn = document.createElement("button");
        retryBtn.type = "button";
        retryBtn.className = "acode-error-retry";
        retryBtn.textContent = "重新加载";
        retryBtn.addEventListener("click", () => void this.reloadFromKernel());
        this.errorBannerEl.append(msg, retryBtn);
        this.shellEl.insertBefore(this.errorBannerEl, this.tabsRowEl);
      }
    } else if (this.errorBannerEl) {
      this.errorBannerEl.remove();
      this.errorBannerEl = undefined;
    }
  }

  private async reloadFromKernel() {
    try {
      const attrs = await getBlockAttrs(this.blockId);
      const decoded = decodeTabsStrict(attrs[ATTR_TABS]);
      if (decoded.error) {
        showMessage("重新加载失败：块属性数据仍无法解析。", 4000, "error");
        return;
      }
      this.decodeError = undefined;
      this.dirty = false;
      this.lastSavedSignature = "";
      this.applyExternalAttrs(attrs);
      showMessage("已重新加载代码块数据。");
    } catch (err) {
      showMessage(`重新加载失败：${String((err as Error).message || err)}`, 4000, "error");
    }
  }

  private syncLangSelectOptions() {
    const normalized = normalizeLanguageId(this.activeTab.lang);
    const options = getLanguageSelectOptions(normalized);
    const currentCount = this.langSelectEl.options.length;
    const needsRebuild = currentCount !== options.length
      || !Array.from(this.langSelectEl.options).some((opt) => opt.value === normalized);

    if (needsRebuild) {
      this.langSelectEl.replaceChildren();
      for (const option of options) {
        const item = document.createElement("option");
        item.value = option.value;
        item.textContent = option.label;
        this.langSelectEl.append(item);
      }
    }
    this.langSelectEl.value = normalized;
  }

  private createEditorState(tab: CodeTab): EditorState {
    return EditorState.create({
      doc: tab.code,
      extensions: getCodeMirrorBaseExtensions((code) => {
        if (this.suppressDocChange) return;
        if (this.activeTab.code === code) return;
        this.activeTab.code = code;
        this.schedulePersist();
      }, tab.lang),
    });
  }

  private mountCodeMirror() {
    this.editorView?.destroy();
    this.editorView = new EditorView({
      parent: this.editorHostEl,
      state: this.createEditorState(this.activeTab),
    });
  }

  private syncEditorViewWithActiveTab() {
    if (!this.editorView) {
      this.mountCodeMirror();
      return;
    }
    const currentDoc = this.editorView.state.doc.toString();
    const targetCode = this.activeTab.code;
    this.suppressDocChange = true;
    try {
      if (currentDoc !== targetCode) {
        this.editorView.dispatch({
          changes: { from: 0, to: currentDoc.length, insert: targetCode },
          effects: languageCompartment.reconfigure(getLanguageExtension(this.activeTab.lang)),
        });
      } else {
        this.editorView.dispatch({
          effects: languageCompartment.reconfigure(getLanguageExtension(this.activeTab.lang)),
        });
      }
    } finally {
      this.suppressDocChange = false;
    }
  }

  private switchActiveTab(tabId: string) {
    if (this.activeTabId === tabId) return;
    this.activeTabId = tabId;
    this.schedulePersist();

    this.tabsEl.querySelectorAll<HTMLButtonElement>(".acode-tab").forEach((btn) => {
      btn.classList.toggle("acode-tab-active", btn.dataset.tabId === this.activeTabId);
    });
    this.tabTitleInputEl.value = this.activeTab.label;
    this.syncLangSelectOptions();
    this.metaEl.textContent = this.tabs.length === 1
      ? getLanguageLabel(this.activeTab.lang)
      : `${this.tabs.length} tabs`;

    if (!this.collapsed) {
      if (this.editorView) {
        this.editorView.setState(this.createEditorState(this.activeTab));
      } else {
        this.mountCodeMirror();
      }
    }
  }

  private renderTabs() {
    this.tabsEl.replaceChildren();
    let draggedTabId = "";
    let dragged = false;
    let suppressClickUntil = 0;

    this.tabs.forEach((tab) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = `acode-tab${tab.id === this.activeTabId ? " acode-tab-active" : ""}`;
      button.dataset.tabId = tab.id;
      button.textContent = tab.label || getLanguageLabel(tab.lang);
      button.draggable = false;
      button.title = `${button.textContent} (${normalizeLanguageId(tab.lang)})`;

      button.addEventListener("click", () => {
        if (performance.now() < suppressClickUntil) return;
        this.switchActiveTab(tab.id);
      });

      button.addEventListener("pointerdown", (event) => {
        if (event.button !== 0 || this.tabs.length <= 1) return;
        draggedTabId = tab.id;
        dragged = false;
        const startX = event.clientX;
        const startY = event.clientY;
        button.setPointerCapture?.(event.pointerId);

        const onMove = (moveEvent: PointerEvent) => {
          if (!draggedTabId) return;
          if (!dragged && Math.hypot(moveEvent.clientX - startX, moveEvent.clientY - startY) > 4) {
            dragged = true;
            button.classList.add("acode-tab-dragging");
          }
          if (!dragged) return;

          const target = document.elementFromPoint(moveEvent.clientX, moveEvent.clientY)?.closest<HTMLButtonElement>(".acode-tab");
          const targetId = target?.dataset.tabId || "";
          if (!target || !targetId || targetId === draggedTabId || !this.tabsEl.contains(target)) return;

          const sourceIndex = this.tabs.findIndex((item) => item.id === draggedTabId);
          const targetIndex = this.tabs.findIndex((item) => item.id === targetId);
          if (sourceIndex < 0 || targetIndex < 0) return;

          this.moveTab(draggedTabId, targetId);
          if (sourceIndex < targetIndex) this.tabsEl.insertBefore(button, target.nextSibling);
          else this.tabsEl.insertBefore(button, target);
        };

        const onEnd = () => {
          button.classList.remove("acode-tab-dragging");
          if (dragged) {
            suppressClickUntil = performance.now() + 300;
            this.schedulePersist();
          }
          draggedTabId = "";
          button.removeEventListener("pointermove", onMove);
          button.removeEventListener("pointerup", onEnd);
          button.removeEventListener("pointercancel", onEnd);
        };

        button.addEventListener("pointermove", onMove);
        button.addEventListener("pointerup", onEnd);
        button.addEventListener("pointercancel", onEnd);
      });

      this.tabsEl.append(button);
    });
  }

  private updateActiveTabButton(label: string) {
    const button = this.tabsEl.querySelector<HTMLButtonElement>(
      `.acode-tab[data-tab-id="${this.escapeSelectorValue(this.activeTabId)}"]`,
    );
    if (!button) return;
    button.textContent = label;
    button.title = `${label} (${normalizeLanguageId(this.activeTab.lang)})`;
  }

  private svgButton(svg: string, title: string, onClick: () => void) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "acode-icon-button";
    button.title = title;
    button.ariaLabel = title;
    button.innerHTML = svg;
    button.addEventListener("click", onClick);
    return button;
  }

  private async copyActiveCode() {
    const code = this.activeTab.code || "";
    const ok = await copyTextToClipboard(code);
    if (!ok) {
      showMessage("复制失败，请手动选中代码复制。", 3000, "error");
      return;
    }

    window.clearTimeout(this.copyResetTimer);
    this.copyBtnEl.classList.add("acode-copy-success");
    this.copyBtnEl.innerHTML = SVG_CHECK;
    this.copyBtnEl.title = "已复制";
    this.copyResetTimer = window.setTimeout(() => {
      if (this.destroyed) return;
      this.copyBtnEl.classList.remove("acode-copy-success");
      this.copyBtnEl.innerHTML = SVG_COPY;
      this.copyBtnEl.title = "复制代码";
    }, 1600);
  }

  private toggleCollapsed() {
    this.collapsed = !this.collapsed;
    this.schedulePersist();
    this.syncUiFromState(false);
  }

  private addTab() {
    const tab = makeTab("", this.activeTab.lang, this.tabs.length + 1);
    this.tabs.push(tab);
    this.activeTabId = tab.id;
    this.schedulePersist();
    this.syncUiFromState(false);
    if (!this.collapsed && this.editorView) {
      this.editorView.setState(this.createEditorState(this.activeTab));
      this.editorView.focus();
    }
  }

  private removeActiveTab() {
    if (this.tabs.length === 1) {
      showMessage("至少需要保留一个标签页。");
      return;
    }
    const index = this.tabs.findIndex((tab) => tab.id === this.activeTabId);
    this.tabs.splice(Math.max(index, 0), 1);
    this.activeTabId = this.tabs[Math.max(0, index - 1)]?.id || this.tabs[0].id;
    this.schedulePersist();
    this.syncUiFromState(false);
    if (!this.collapsed && this.editorView) {
      this.editorView.setState(this.createEditorState(this.activeTab));
    }
  }

  private moveTab(sourceId: string, targetId: string) {
    if (sourceId === targetId) return;
    const sourceIndex = this.tabs.findIndex((tab) => tab.id === sourceId);
    const targetIndex = this.tabs.findIndex((tab) => tab.id === targetId);
    if (sourceIndex < 0 || targetIndex < 0) return;
    const [source] = this.tabs.splice(sourceIndex, 1);
    this.tabs.splice(targetIndex, 0, source);
  }

  private escapeSelectorValue(value: string) {
    return typeof CSS !== "undefined" && CSS.escape
      ? CSS.escape(value)
      : value.replaceAll("\\", "\\\\").replaceAll("\"", "\\\"");
  }

  private async persist(): Promise<void> {
    if (this.decodeError) return;
    if (this.persistInFlight) {
      this.persistQueued = true;
      await this.persistInFlight;
      return;
    }

    const attrs = attrsFromTabs(this.tabs, this.activeTabId, this.collapsed, this.blockTitle);
    const signature = getAttrsSignature(attrs);
    this.dirty = false;

    const run = (async () => {
      try {
        await setBlockAttrs(this.blockId, attrs);
        this.lastSavedSignature = signature;
        this.onPersistSuccess?.(this.blockId, attrs, this);
      } catch (err) {
        this.dirty = true;
        console.error("Persist Advanced Code failed:", err);
        if (!this.destroyed) {
          showMessage(`保存代码块失败：${String((err as Error).message || err)}`, 4000, "error");
        }
      }
    })();

    this.persistInFlight = run;
    try {
      await run;
    } finally {
      this.persistInFlight = null;
      if (this.persistQueued || this.dirty) {
        this.persistQueued = false;
        await this.persist();
      }
    }
  }

  private async convertToNative() {
    try {
      await this.flushPersist();
      if (this.onNativeConversion) {
        await this.onNativeConversion(this.blockId, this.tabs);
        return;
      }

      let previousId = this.blockId;
      for (const tab of this.tabs.slice(1)) {
        const result = await insertBlockMarkdown(makeNativeCodeMarkdown(tab), previousId);
        previousId = result[0]?.doOperations?.[0]?.id || previousId;
      }
      showMessage("已转换为原生代码块。");
    } catch (err) {
      console.error("Convert Advanced Code to native failed:", err);
      showMessage(`转换失败：${String((err as Error).message || err)}`, 4000, "error");
    }
  }
}
