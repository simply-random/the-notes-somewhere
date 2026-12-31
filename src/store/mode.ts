/**
 * True in the build for GitHub Pages (`npm run build:pages`), which has no server behind it: notes stay on
 * this device, and what needs the server (sync, page history, reminders while closed) is left out.
 */
export const LOCAL_ONLY = import.meta.env.VITE_LOCAL_ONLY === '1';
