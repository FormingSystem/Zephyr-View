'use strict';

// Slot zero is the main path. Reuse the five branch colors locally on large graphs.
globalThis.ZephyrFlowRoutePalette = (initialRoute = 0) => {
  const branchCount = 5;
  let previous = initialRoute;
  return (parentRoute, neighbors = []) => {
    const occupied = new Set(neighbors);
    let chosen;
    for (let offset = 0; offset < branchCount; offset++) {
      const color = 1 + (previous + offset) % branchCount;
      if (color === parentRoute) continue;
      chosen ??= color;
      if (!occupied.has(color)) {
        chosen = color;
        break;
      }
    }
    previous = chosen;
    return chosen;
  };
};
