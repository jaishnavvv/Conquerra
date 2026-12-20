type Listener = () => void;
const listeners = new Set<Listener>();

export function subscribeTerritoryCells(listener: Listener) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function notifyTerritoryCellsChanged() {
  listeners.forEach((listener) => listener());
}
