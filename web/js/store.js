// Session summaries stay in this browser only.
const KEY = 'diy-focus-sessions';
export const load = () => { try { return JSON.parse(localStorage.getItem(KEY)) ?? []; } catch { return []; } };
export const save = s => localStorage.setItem(KEY, JSON.stringify([...load(), s]));
export const clear = () => localStorage.removeItem(KEY);

export function download(name, text) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'text/csv' }));
  a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
