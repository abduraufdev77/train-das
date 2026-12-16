/** Built for the Android phone app (`vite build --mode app`): Live and Reports tabs, the native bridge. */
export const IS_APP = import.meta.env.MODE === "app";
/** where the simulator lives: the first tab on the web, the second in the phone app (after Live) */
export const SIM_PATH = IS_APP ? "/simulyator" : "/";
