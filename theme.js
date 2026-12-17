// Loaded in <head> so the popup never flashes the wrong theme.
document.documentElement.dataset.theme = localStorage.theme
  || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
