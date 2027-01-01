export interface IconCategory { id: string; label: string }
export interface IconEntry { id: string; label: string; categories: string[]; keywords: string[]; d: string[] }
export type ColorFamilyId = "native" | "pastel" | "accent" | "semantic";
export interface ColorFamily { id: ColorFamilyId | string; label: string; description?: string }
export interface ColorToken { id: string; label: string; family: ColorFamilyId | string; bg: string; border: string; accent: string; text: string; hoverBg: string }
export declare const ICON_CATEGORIES: IconCategory[];
export declare const ICON_LIBRARY: IconEntry[];
export declare const CARD_ICON_LIBRARY: IconEntry[];
export declare function searchIcons(query?: string, category?: string): IconEntry[];
export declare const COLOR_FAMILIES: ColorFamily[];
export declare const CARD_COLOR_PALETTE: ColorToken[];
export declare const COLOR_PALETTE: ColorToken[];
export declare function getColorsByFamily(family?: string): ColorToken[];
export declare function hasColorId(id: string): boolean;
export declare function resolveCardIcon(rawIcon?: string, fallbackIdx?: number): string;
export declare function resolveCardColor(rawColor?: string, fallbackIdx?: number): string;
export declare function getCardIconEntry(id?: string): IconEntry;
export declare function getCardColorEntry(id?: string): ColorToken;

export declare const RECENT_ICON_STORAGE_KEY: string;
export declare const DEFAULT_RECENT_ICON_IDS: string[];
export declare function loadRecentIconIds(storageKey?: string, storage?: Pick<Storage, "getItem" | "setItem"> | null): string[];
export declare function recordRecentIconId(iconId: string, storageKey?: string, storage?: Pick<Storage, "getItem" | "setItem"> | null, maxItems?: number): string[];
export declare function getRecentIconEntries(storageKey?: string, limit?: number, storage?: Pick<Storage, "getItem" | "setItem"> | null): IconEntry[];
export interface IconPickerTabDef { id: string; label: string; title: string }
export declare const PICKER_TAB_DEFS: IconPickerTabDef[];
export declare function bindPopoverOutsideDismiss(doc: Pick<Document, "addEventListener" | "removeEventListener"> | null | undefined, isInsideTarget: (target: EventTarget | null) => boolean, onDismiss: () => void): () => void;
export interface IconColorPanelProps { icon?: string; color?: string; onChange?: (patch: { icon?: string; color?: string }) => void; onClose?: () => void; closeOnSelectIcon?: boolean; closeOnSelectColor?: boolean; swatches?: ColorToken[]; recentLimit?: number; storageKey?: string }
export declare function createIconColorPicker(React: any): { IconColorPanel: (props: IconColorPanelProps) => any; PICKER_TAB_DEFS: IconPickerTabDef[] };
export interface UITokens { borderWidth: string; radius: { xs: string; sm: string; md: string; lg: string; pill: string }; color: Record<string, string> }
export declare const UI_TOKENS: UITokens;
export declare const CONFIRM_DELETE_CSS: string;
export interface ConfirmDeleteButtonProps { onConfirm?: () => void; label?: string; title?: string; confirmTitle?: string; confirmContent?: any; compact?: boolean; size?: number; fixedWidth?: boolean; radius?: string; timeoutMs?: number; icon?: any; idleStyle?: Record<string, any>; buttonProps?: Record<string, any> }
export declare function createConfirmDeleteButton(React: any): { ConfirmDeleteButton: (props: ConfirmDeleteButtonProps) => any; CONFIRM_DELETE_CSS: string };
