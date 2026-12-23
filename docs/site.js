// Copy buttons, the agent tabs in the install guide, the arrows of the result sliders,
// and the short clips.
// Without JavaScript the commands can still be selected every agent is shown, and
// the sliders still scroll by hand.
(() => {
  for (const button of document.querySelectorAll('.copy')) {
    const label = button.textContent;
    const pre = button.parentNode.querySelector('pre');
    button.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(pre.textContent);
        button.textContent = button.dataset.done;
      } catch {
        getSelection().selectAllChildren(pre);
        button.textContent = button.dataset.failed;
      }
      setTimeout(() => { button.textContent = label; }, 1800);
    });
  }

  /** Clicks and arrow keys on a row of tabs. */
  function wire(tabs, select) {
    tabs.forEach((tab, i) => {
      tab.addEventListener('click', () => select(i));
      tab.addEventListener('keydown', (event) => {
        const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
        if (!step) return;
        event.preventDefault();
        const next = (i + step + tabs.length) % tabs.length;
        select(next);
        tabs[next].focus();
      });
    });
  }
  function mark(tabs, index) {
    tabs.forEach((tab, i) => {
      tab.setAttribute('aria-selected', String(i === index));
      tab.tabIndex = i === index ? 0 : -1;
    });
  }

  const agents = document.querySelector('.agents');
  if (agents) {
    const tabs = [...agents.querySelectorAll('[role=tab]')];
    const panels = tabs.map((tab) => document.getElementById(tab.getAttribute('aria-controls')));
    const select = (index) => {
      mark(tabs, index);
      panels.forEach((panel, i) => { panel.hidden = i !== index; });
    };
    panels.forEach((panel, i) => {
      panel.setAttribute('role', 'tabpanel');
      panel.setAttribute('aria-labelledby', tabs[i].id);
    });
    agents.querySelector('[role=tablist]').hidden = false;
    wire(tabs, select);
    select(0);
  }

  for (const slider of document.querySelectorAll('.slider')) {
    const row = slider.querySelector('.slides');
    const slides = [...row.children];
    const [prev, next] = slider.querySelectorAll('.slider-nav button');
    const step = () => slides[1].offsetLeft - slides[0].offsetLeft;
    const smooth = matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
    const update = () => {
      const first = Math.round(row.scrollLeft / step());
      const last = Math.min(slides.length, first + Math.round((row.clientWidth + 16) / step()));
      slider.querySelector('.count').textContent = `${last > first + 1 ? `${first + 1}–${last}` : last} / ${slides.length}`;
      prev.disabled = first === 0;
      next.disabled = last === slides.length;
    };
    const go = (direction) => row.scrollTo({ left: (Math.round(row.scrollLeft / step()) + direction) * step(), behavior: smooth });
    prev.addEventListener('click', () => go(-1));
    next.addEventListener('click', () => go(1));
    row.addEventListener('scroll', update, { passive: true });
    addEventListener('resize', update);
    slider.querySelector('.slider-nav').hidden = false;
    update();
  }

  // A clip plays only while it is on screen, and not by itself for visitors who asked for less motion.
  for (const clip of document.querySelectorAll('.clip')) {
    const video = clip.querySelector('video');
    const button = clip.querySelector('button');
    let wanted = !matchMedia('(prefers-reduced-motion: reduce)').matches;
    let seen = false;
    const update = () => {
      if (wanted && seen) video.play().catch(() => {});
      else video.pause();
      clip.toggleAttribute('data-playing', wanted);
      button.setAttribute('aria-label', wanted ? button.dataset.pause : button.dataset.play);
    };
    button.addEventListener('click', () => { wanted = !wanted; update(); });
    new IntersectionObserver((entries) => { seen = entries.at(-1).isIntersecting; update(); }, { threshold: 0.3 }).observe(clip);
    button.hidden = false;
    update();
  }

  // The hero scene rests while it is off screen.
  const demo = document.querySelector('.demo');
  new IntersectionObserver((entries) => demo.classList.toggle('away', !entries.at(-1).isIntersecting)).observe(demo);
})();
