import { fetchPost } from "siyuan";
import { DEFAULT_LANG, getLanguageLabel, normalizeLanguageId } from "./languages";
import type { BlockAttrs, CodeTab, KernelResponse, NativeCodeBlock, TransactionResult } from "./types";

export const ATTR_MARKER = "custom-advanced-code";
export const ATTR_TITLE = "custom-advanced-code-title";
export const ATTR_TABS = "custom-advanced-code-tabs";
export const ATTR_ACTIVE_TAB = "custom-advanced-code-active-tab";
export const ATTR_COLLAPSED = "custom-advanced-code-collapsed";
export const ATTR_VERSION = "custom-advanced-code-version";
export const STORAGE_INDEX = "advanced-code-block-index.json";

export const ACODE_WATCHED_ATTRS = [
  ATTR_MARKER,
  ATTR_TITLE,
  ATTR_TABS,
  ATTR_ACTIVE_TAB,
  ATTR_COLLAPSED,
] as const;

export type DecodeTabsResult = {
  tabs: CodeTab[];
  error?: string;
};

export function makeTab(code = "", lang = DEFAULT_LANG, index = 1): CodeTab {
  const normalizedLang = normalizeLanguageId(lang);
  return {
    id: `tab-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}-${index}`,
    label: getLanguageLabel(normalizedLang),
    code,
    lang: normalizedLang,
  };
}

export function makeInitialTabs(code = "", lang = DEFAULT_LANG): CodeTab[] {
  return [{ ...makeTab(code, lang, 1), id: "tab-1" }];
}

export function normalizeTabs(tabs: CodeTab[]): CodeTab[] {
  const normalized = tabs
    .filter((tab) => tab && typeof tab === "object")
    .map((tab, index) => {
      const lang = normalizeLanguageId(tab.lang || DEFAULT_LANG);
      return {
        id: String(tab.id || `tab-${index + 1}`),
        label: String(tab.label || getLanguageLabel(lang)).replace(/[\r\n]+/g, " "),
        code: String(tab.code || "").replace(/\r\n?/g, "\n"),
        lang,
      };
    });

  return normalized.length > 0 ? normalized : makeInitialTabs();
}

export function encodeTabs(tabs: CodeTab[]) {
  const json = JSON.stringify(normalizeTabs(tabs));
  const bytes = new TextEncoder().encode(json);
  const chunkSize = 0x2000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    parts.push(String.fromCharCode(...chunk));
  }
  return btoa(parts.join("")).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

export function decodeTabsStrict(raw: string | undefined): DecodeTabsResult {
  const cleaned = typeof raw === "string" ? raw.trim() : "";
  if (!cleaned) {
    return { tabs: makeInitialTabs() };
  }

  try {
    const normalizedBase64 = cleaned.replaceAll("-", "+").replaceAll("_", "/");
    const padLen = (4 - (normalizedBase64.length % 4)) % 4;
    const padded = normalizedBase64 + "=".repeat(padLen);
    const binary = atob(padded);
    const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
    const parsed = JSON.parse(new TextDecoder().decode(bytes));
    if (Array.isArray(parsed)) {
      return { tabs: normalizeTabs(parsed as CodeTab[]) };
    }
  } catch {
    // Fallback to raw JSON below.
  }

  try {
    const parsed = JSON.parse(cleaned);
    if (Array.isArray(parsed)) {
      return { tabs: normalizeTabs(parsed as CodeTab[]) };
    }
  } catch {
    // Decoding failed; report error so caller won't overwrite stored data.
  }

  return {
    tabs: makeInitialTabs(),
    error: "Failed to decode saved Advanced Code data.",
  };
}

export function decodeTabs(raw: string | undefined): CodeTab[] {
  return decodeTabsStrict(raw).tabs;
}

export function getDefaultBlockTitle(tabs: CodeTab[]) {
  const firstTab = normalizeTabs(tabs)[0];
  return firstTab.label || getLanguageLabel(firstTab.lang);
}

export function sanitizeSingleLine(value: string | undefined) {
  return String(value || "").replace(/[\r\n]+/g, " ").trim();
}

export function decodeBlockTitle(attrs: BlockAttrs, tabs: CodeTab[]) {
  return sanitizeSingleLine(attrs[ATTR_TITLE]) || getDefaultBlockTitle(tabs);
}

export function attrsFromTabs(tabs: CodeTab[], activeTabId?: string, collapsed = false, title?: string): BlockAttrs {
  const normalizedTabs = normalizeTabs(tabs);
  const active = activeTabId && normalizedTabs.some((tab) => tab.id === activeTabId)
    ? activeTabId
    : normalizedTabs[0].id;

  return {
    [ATTR_MARKER]: "true",
    [ATTR_TITLE]: sanitizeSingleLine(title) || getDefaultBlockTitle(normalizedTabs),
    [ATTR_TABS]: encodeTabs(normalizedTabs),
    [ATTR_ACTIVE_TAB]: active,
    [ATTR_COLLAPSED]: collapsed ? "true" : "false",
    [ATTR_VERSION]: "1",
  };
}

export function getAttrsSignature(attrs: BlockAttrs): string {
  return JSON.stringify([
    attrs[ATTR_TITLE] || "",
    attrs[ATTR_TABS] || "",
    attrs[ATTR_ACTIVE_TAB] || "",
    attrs[ATTR_COLLAPSED] === "true" ? "true" : "false",
  ]);
}

export function readAdvancedCodeAttrsFromElement(element: HTMLElement): BlockAttrs | null {
  if (element.getAttribute(ATTR_MARKER) !== "true") return null;
  const tabsAttr = element.getAttribute(ATTR_TABS);
  if (tabsAttr === null) return null;
  return {
    [ATTR_MARKER]: "true",
    [ATTR_TITLE]: element.getAttribute(ATTR_TITLE) || "",
    [ATTR_TABS]: tabsAttr,
    [ATTR_ACTIVE_TAB]: element.getAttribute(ATTR_ACTIVE_TAB) || "",
    [ATTR_COLLAPSED]: element.getAttribute(ATTR_COLLAPSED) || "false",
    [ATTR_VERSION]: element.getAttribute(ATTR_VERSION) || "1",
  };
}

function escapeIal(value: string) {
  return value
    .replace(/\r\n?/g, " ")
    .replace(/\n/g, " ")
    .replaceAll("\\", "\\\\")
    .replaceAll("\"", "\\\"");
}

function filterPreservableAttrs(attrs?: BlockAttrs): BlockAttrs {
  if (!attrs) return {};
  const preserved: BlockAttrs = {};
  for (const [key, value] of Object.entries(attrs)) {
    if (!value) continue;
    if (key.startsWith("custom-advanced-code")) continue;
    if (key === "bookmark" || key === "name" || key === "alias" || key === "memo" || key.startsWith("custom-")) {
      preserved[key] = value;
    }
  }
  return preserved;
}

export function makeAdvancedCodeMarkdown(
  tabs: CodeTab[],
  activeTabId?: string,
  extraAttrs?: BlockAttrs,
) {
  const attrs = {
    ...filterPreservableAttrs(extraAttrs),
    ...attrsFromTabs(tabs, activeTabId, false, getDefaultBlockTitle(tabs)),
  };
  const ial = Object.entries(attrs)
    .map(([key, value]) => `${key}="${escapeIal(value)}"`)
    .join(" ");

  return `Advanced Code\n{: ${ial}}`;
}

export function makeNativeCodeMarkdown(tab: CodeTab, blockId?: string) {
  const lang = normalizeLanguageId(tab.lang || DEFAULT_LANG);
  const code = String(tab.code || "").replace(/\r\n?/g, "\n").replace(/\n$/, "");
  let maxBackticks = 0;
  const matches = code.match(/`+/g);
  if (matches) {
    for (const run of matches) {
      if (run.length > maxBackticks) maxBackticks = run.length;
    }
  }
  const fence = "`".repeat(Math.max(3, maxBackticks + 1));
  const ial = blockId ? `\n{: id="${escapeIal(blockId)}"}` : "";
  if (!code) {
    return `${fence}${lang}\n${fence}${ial}`;
  }
  return `${fence}${lang}\n${code}\n${fence}${ial}`;
}

export function post<T>(url: string, data: unknown): Promise<T> {
  return new Promise((resolve, reject) => {
    fetchPost(url, data, (rawResponse) => {
      const response = rawResponse as KernelResponse<T>;
      if (!response || response.code !== 0) {
        reject(new Error(response?.msg || `${url} failed with code ${response?.code}`));
        return;
      }
      resolve(response.data);
    });
  });
}

export async function getBlockAttrs(id: string): Promise<BlockAttrs> {
  return post<BlockAttrs>("/api/attr/getBlockAttrs", { id });
}

export async function setBlockAttrs(id: string, attrs: BlockAttrs): Promise<void> {
  await post<null>("/api/attr/setBlockAttrs", { id, attrs });
}

export async function updateBlockMarkdown(id: string, markdown: string): Promise<TransactionResult[]> {
  return post<TransactionResult[]>("/api/block/updateBlock", {
    id,
    dataType: "markdown",
    data: markdown,
    lockType: false,
  });
}

export async function insertBlockMarkdown(markdown: string, previousID: string): Promise<TransactionResult[]> {
  return post<TransactionResult[]>("/api/block/insertBlock", {
    dataType: "markdown",
    data: markdown,
    previousID,
  });
}

export async function querySql<T>(stmt: string): Promise<T[]> {
  return post<T[]>("/api/query/sql", { stmt });
}

export async function getBlockKramdown(id: string): Promise<string> {
  const data = await post<{ id: string; kramdown: string }>("/api/block/getBlockKramdown", { id });
  return data.kramdown || "";
}

export function parseNativeCodeKramdown(kramdown: string): NativeCodeBlock {
  const normalized = String(kramdown || "").replace(/\r\n?/g, "\n").trimEnd();
  const withoutIal = normalized.replace(/\n\{:[^\n]*\}\s*$/, "");
  const openMatch = withoutIal.match(/^(```+|~~~+)([^\n]*)\n([\s\S]*)$/);
  if (!openMatch) {
    return { isCodeBlock: false, code: "", lang: "" };
  }

  const fence = openMatch[1];
  const langRaw = openMatch[2].trim();
  const rest = openMatch[3];

  if (rest === fence) {
    return {
      isCodeBlock: true,
      lang: normalizeLanguageId(langRaw || DEFAULT_LANG),
      code: "",
    };
  }

  const closingSuffix = `\n${fence}`;
  if (!rest.endsWith(closingSuffix)) {
    return { isCodeBlock: false, code: "", lang: "" };
  }

  return {
    isCodeBlock: true,
    lang: normalizeLanguageId(langRaw || DEFAULT_LANG),
    code: rest.slice(0, -closingSuffix.length),
  };
}

export async function readNativeCodeBlock(id: string): Promise<NativeCodeBlock> {
  return parseNativeCodeKramdown(await getBlockKramdown(id));
}

export async function saveKnownBlockId(
  plugin: { loadData(name: string): Promise<unknown>; saveData(name: string, data: unknown): Promise<void> },
  blockId: string,
) {
  if (!blockId) return;
  let ids: string[] = [];
  try {
    const value = await plugin.loadData(STORAGE_INDEX);
    if (Array.isArray(value)) ids = value.filter((id) => typeof id === "string");
  } catch {
    ids = [];
  }
  if (!ids.includes(blockId)) {
    ids.push(blockId);
    await plugin.saveData(STORAGE_INDEX, ids);
  }
}
