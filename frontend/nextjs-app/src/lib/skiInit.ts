/** Server-safe part of the ski-style setting (the hook lives in skiStyle.ts, a client module). */
export const SKI_KEY = "trailblaze_ski_style";
/** Runs in <head> before first paint, next to the theme script. A constant string. */
export const SKI_INIT_SCRIPT = `(function(){try{if(localStorage.getItem("${SKI_KEY}")==="1")document.documentElement.setAttribute("data-ski","1")}catch(e){}})();`;

