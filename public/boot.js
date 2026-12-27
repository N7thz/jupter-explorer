// Roda antes do app: pinta a tela de carregamento com o tema salvo (src/shell/Themes.tsx grava "jupter.boot").
try {
  const b = JSON.parse(localStorage.getItem("jupter.boot"));
  const side = b.mode === "system" ? (matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark") : b.mode;
  for (const [k, v] of b[side]) document.documentElement.style.setProperty(k, v);
  document.documentElement.dataset.booted = "";
} catch { /* primeira abertura: valem as cores do index.html */ }
