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
