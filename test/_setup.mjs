// Ambiente mínimo para carregar módulos da janela (src/renderer/js) no Node: window.api falso que só anota gravações.
export const writes = [];
globalThis.window = { api: { store: { set: (path, value) => writes.push([path, value]) } } };
globalThis.document = { querySelectorAll: () => [], documentElement: {} };
