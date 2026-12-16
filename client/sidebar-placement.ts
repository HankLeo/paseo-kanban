export type SidebarSection = "header" | "footer";

export interface SidebarPlacementInput {
  readonly platform: string;
  readonly width: number;
  readonly isPad?: boolean;
}

/**
 * Matches Paseo's COMPACT_VIEWPORT_MAX_WIDTH: viewports narrower than 600pt use
 * the compact mobile sidebar (header items sit below Usage); at or above 600pt
 * Paseo renders the desktop sidebar (Usage and plugin entries live in the footer).
 */
export const COMPACT_SIDEBAR_MAX_WIDTH = 600;

export function isNativeSidebarPlatform(platform: string): boolean {
  return platform === "ios" || platform === "android";
}

export function resolveSidebarSection(input: SidebarPlacementInput): SidebarSection {
  const { platform, width, isPad } = input;
  // Web and desktop always keep the footer entry, even when the browser is narrow.
  if (!isNativeSidebarPlatform(platform)) return "footer";

  if (Number.isFinite(width) && width > 0) {
    return width < COMPACT_SIDEBAR_MAX_WIDTH ? "header" : "footer";
  }

  // Startup fallback when dimensions are not usable yet: iPads default to the
  // wide (footer) layout, phones default to the compact (header) layout.
  if (platform === "ios" && isPad === true) return "footer";
  return "header";
}

export type SidebarItemRemover = () => void;
export type DimensionsSubscriptionRemover = () => void;

export interface BindSidebarPlacementInput {
  readonly platform: string;
  readonly width: number;
  readonly isPad?: boolean;
  readonly registerHeader: () => SidebarItemRemover;
  readonly registerFooter: () => SidebarItemRemover;
  readonly subscribeDimensions?: (
    onWidthChange: (width: number) => void,
  ) => DimensionsSubscriptionRemover;
}

export interface SidebarPlacementBinding {
  readonly getSection: () => SidebarSection | null;
  readonly syncCompact: (compact: boolean) => void;
  readonly dispose: () => void;
}

/**
 * Registers exactly one sidebar entry (header or footer) and keeps it in sync
 * with viewport width and the host's layout.compact on native platforms.
 * Replacements are registered before the previous entry is removed so a failed
 * registration never leaves the plugin without a sidebar entry.
 */
export function bindSidebarPlacement(input: BindSidebarPlacementInput): SidebarPlacementBinding {
  const { platform, isPad, registerHeader, registerFooter, subscribeDimensions } = input;
  let currentSection: SidebarSection | null = null;
  let currentRemover: SidebarItemRemover | null = null;
  let unsubscribeDimensions: DimensionsSubscriptionRemover | null = null;
  let disposed = false;

  const registerSection = (section: SidebarSection): SidebarItemRemover =>
    section === "header" ? registerHeader() : registerFooter();

  const removeCurrentItem = () => {
    const remover = currentRemover;
    currentRemover = null;
    currentSection = null;
    if (remover) remover();
  };

  const switchSection = (nextSection: SidebarSection, source: "dimensions" | "layout") => {
    if (disposed || nextSection === currentSection) return;
    let nextRemover: SidebarItemRemover;
    try {
      // Header and footer ids live in independent host Sets, so registering the
      // replacement first is safe; if it throws, the current entry stays active.
      nextRemover = registerSection(nextSection);
    } catch (error) {
      console.warn(
        `[paseo-kanban] Failed to move sidebar entry to ${nextSection} (${source})`,
        error,
      );
      return;
    }
    const previousRemover = currentRemover;
    currentSection = nextSection;
    currentRemover = nextRemover;
    if (previousRemover) {
      try {
        previousRemover();
      } catch (error) {
        console.warn(
          `[paseo-kanban] Failed to remove previous sidebar entry after moving to ${nextSection}`,
          error,
        );
      }
    }
  };

  // Initial contribution registration must surface errors to the host.
  const initialSection = resolveSidebarSection({ platform, width: input.width, isPad });
  const initialRemover = registerSection(initialSection);
  currentSection = initialSection;
  currentRemover = initialRemover;

  if (isNativeSidebarPlatform(platform) && subscribeDimensions) {
    unsubscribeDimensions = subscribeDimensions((width) => {
      if (disposed) return;
      // Ignore transitional invalid widths so the entry does not flicker.
      if (!Number.isFinite(width) || width <= 0) return;
      switchSection(resolveSidebarSection({ platform, width, isPad }), "dimensions");
    });
  }

  return {
    getSection: () => currentSection,
    syncCompact(compact) {
      if (!isNativeSidebarPlatform(platform)) return;
      switchSection(compact ? "header" : "footer", "layout");
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      const unsubscribe = unsubscribeDimensions;
      unsubscribeDimensions = null;
      try {
        if (unsubscribe) unsubscribe();
      } finally {
        removeCurrentItem();
      }
    },
  };
}
