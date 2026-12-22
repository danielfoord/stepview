// Runs before the page is first painted, so that it never shows the other theme.
// A file of its own because the content security policy allows no inline scripts.
// src/theme.ts takes over from here.
(function () {
  var choice = localStorage.getItem("theme");
  var light = choice === "light" || (choice !== "dark" && matchMedia("(prefers-color-scheme: light)").matches);
  document.documentElement.dataset.theme = light ? "light" : "dark";
})();
