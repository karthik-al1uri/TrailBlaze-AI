/** Theme preference: "system" (no attribute; prefers-color-scheme decides), "light" or "dark". */
export type ThemeChoice = "system" | "light" | "dark";

export const THEME_KEY = "trailblaze_theme";
export const THEME_CHOICES: ThemeChoice[] = ["system", "light", "dark"];

/**
 * Runs in <head> before first paint (see layout.tsx), so the page never flashes the wrong theme.
 * Keep it tiny and free of interpolation: it is a constant string.
 */
export const THEME_INIT_SCRIPT = `(function(){try{var t=localStorage.getItem("${THEME_KEY}");if(t==="light"||t==="dark")document.documentElement.setAttribute("data-theme",t)}catch(e){}})();`;

export function readTheme(): ThemeChoice {
  try {
    const v = localStorage.getItem(THEME_KEY);
    return v === "light" || v === "dark" ? v : "system";
  } catch {
    return "system";
  }
}

/** Apply the choice to <html> and save it. System removes the attribute. */
export function applyTheme(choice: ThemeChoice) {
  const root = document.documentElement;
  if (choice === "system") root.removeAttribute("data-theme");
  else root.setAttribute("data-theme", choice);
  try {
    localStorage.setItem(THEME_KEY, choice);
  } catch {
    // Private mode or a full quota: the choice applies for this visit only.
  }
}
