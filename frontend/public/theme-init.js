// Aplica o tema salvo ANTES de desenhar a página (evita piscar escuro→claro).
// Fica em arquivo próprio (e não inline) para a política de segurança (CSP) poder proibir scripts inline.
try {
  var t = localStorage.getItem("tb-theme");
  if (t === "light") {
    document.documentElement.setAttribute("data-theme", "light");
    document.querySelector('meta[name="theme-color"]').setAttribute("content", "#f3f5f8");
  }
} catch (e) {}
