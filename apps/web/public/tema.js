(() => {
        const media = matchMedia('(prefers-color-scheme: light)');
        window.aplicarTema = (choice) => {
          document.documentElement.classList.add('changing-theme');
          if (choice) { try { localStorage.setItem('zelador.tema', choice); } catch {} }
          let saved = 'escuro';
          try { saved = localStorage.getItem('zelador.tema') || 'escuro'; } catch {}
          const light = saved === 'claro' || (saved === 'auto' && media.matches);
          document.documentElement.dataset.tema = light ? 'claro' : 'escuro';
          document.querySelector('meta[name="theme-color"]').content = light ? '#EEF1F6' : '#070C17';
          requestAnimationFrame(() => requestAnimationFrame(() => document.documentElement.classList.remove('changing-theme')));
        };
        window.aplicarTema();
        media.addEventListener('change', () => window.aplicarTema());
      })();
// Movimento: "sistema" segue o pedido do sistema (no Windows, Efeitos de animação), "sempre" anima
// mesmo assim e "reduzido" desliga. O CSS e o código leem só data-motion.
(() => {
  const media = matchMedia('(prefers-reduced-motion: reduce)');
  window.sistemaPedeMenosMovimento = () => media.matches;
  window.aplicarMovimento = (choice) => {
    if (choice) { try { localStorage.setItem('zelador.movimento', choice); } catch {} }
    let saved = 'sistema';
    try { saved = localStorage.getItem('zelador.movimento') || 'sistema'; } catch {}
    const reduce = saved === 'reduzido' || (saved === 'sistema' && media.matches);
    document.documentElement.dataset.motion = reduce ? 'reduce' : 'full';
  };
  window.aplicarMovimento();
  media.addEventListener('change', () => window.aplicarMovimento());
})();
