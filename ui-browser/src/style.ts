/**
 * Links the plugin's stylesheet once; the app CSP forbids inline `<style>`, so styles
 * live in `package/style.css` next to `dist/index.js`.
 */
export function linkStyles(): () => void {
  if (typeof document === 'undefined' || !document.head) return () => {};
  const href = new URL(/* @vite-ignore */ '../style.css', import.meta.url);
  const query = new URL(import.meta.url).search;
  if (query) href.search = query;
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = href.href;
  document.head.append(link);
  return () => link.remove();
}
