// Helps the customer choose. Prices and rules come from the server, which checks again on submit and at checkout.
(() => {
  const form = document.querySelector('form.urban');
  if (!form) return;
  const errors = form.querySelector('.urban-errors');
  const total = form.querySelector('.urban-total');
  const submit = form.querySelector('[name=urban_add]');
  const money = (n) => `${n.toLocaleString('he-IL')} ₪`;
  const lines = form.querySelector('.urban-lines');
  const mobile = form.querySelector('.urban-mobile');
  const picture = form.querySelector('.urban-picture');
  let latest = 0;

  // The picture only shows what is chosen or already inside the base model
  function draw() {
    const base = form.querySelector('[data-base]:has(input:checked)');
    const included = base.dataset.included.split(' ');
    const has = (code) => included.includes(code) || Boolean(form.querySelector(`[data-code="${code}"] input:checked`));
    const extra = form.querySelector('[data-code][data-ram]');
    const sticks = Number(base.dataset.ram) / Number(extra.dataset.ram) + Number(extra.querySelector('select').value);
    const on = new Set([`ram${Math.min(sticks, 8)}${has('COOL-LIQ') ? '-liquid' : ''}`]);
    if (has('GPU-HIGH')) on.add('gpu-high'); else if (has('GPU-MID')) on.add('gpu-mid');
    if (has('PSU-750')) on.add('psu');
    if (has('COOL-LIQ')) on.add('liquid');
    for (const size of [1, 2, 4]) if (has(`SSD-${size}TB`)) on.add(`ssd${size}`);
    for (const layer of picture.querySelectorAll('[data-layer]')) layer.classList.toggle('on', on.has(layer.dataset.layer));
  }

  function list(quote) {
    lines.replaceChildren(...Object.entries(quote.lines).map(([code, line]) => {
      const row = form.querySelector(`[data-code="${code}"]`) ?? form.querySelector(`[data-base] input[value="${code}"]`).closest('label');
      const li = document.createElement('li');
      const name = document.createElement('span');
      const price = document.createElement('b');
      name.textContent = row.querySelector('strong').textContent + (line.qty > 1 ? ` × ${line.qty}` : '');
      price.textContent = money(line.qty * line.price);
      li.append(name, price);
      return li;
    }));
  }


  async function refresh() {
    const mine = ++latest;
    submit.disabled = true;
    try {
      const response = await fetch(form.dataset.quote, { method: 'POST', body: new FormData(form) });
      if (!response.ok) throw new Error(response.status);
      const quote = await response.json();
      if (mine !== latest) return; // a newer choice is already on its way

      let removed = false;
      for (const row of form.querySelectorAll('[data-code]')) {
        const reason = quote.blocked[row.dataset.code];
        const input = row.querySelector('input,select');
        if (reason && input.checked) { input.checked = false; removed = true; }
        input.disabled = Boolean(reason);
        row.classList.toggle('is-blocked', Boolean(reason));
        row.querySelector('.urban-why').textContent = reason ?? '';
      }
      if (removed) return refresh();
      draw();
      list(quote);

      errors.replaceChildren(...quote.errors.map((e) => {
        const p = document.createElement('p');
        p.textContent = e.message;
        if (e.fix) {
          const add = document.createElement('button');
          add.type = 'button';
          add.textContent = 'להוסיף';
          add.addEventListener('click', () => {
            form.querySelector(`[data-code="${e.fix}"] input`).checked = true;
            refresh();
          });
          p.append(add);
        }
        return p;
      }));
      const count = Number(form.elements.computers.value);
      total.textContent = count > 1 ? `סה"כ ${money(quote.total)} (${money(quote.each)} למחשב)` : `סה"כ ${money(quote.total)}`;
      submit.disabled = quote.errors.length > 0;
      mobile.firstElementChild.textContent = quote.errors.length ? 'משהו לא מתאים' : money(quote.total);
    } catch {
      if (mine !== latest) return;
      total.textContent = 'לא הצלחנו לעדכן את המחיר. הבחירה תיבדק כשתוסיפו לסל.';
      submit.disabled = false;
    }
  }
  // Moving pictures need a way to stop them
  const stage = form.querySelector('.urban-stage');
  const motion = stage.querySelector('.urban-motion');
  motion.addEventListener('click', () => {
    const still = stage.classList.toggle('is-still');
    motion.setAttribute('aria-pressed', String(still));
  });
  // On a phone the summary is far below, so the total stays at the bottom until the summary is on the screen
  mobile.hidden = false;
  new IntersectionObserver(([entry]) => mobile.classList.toggle('is-away', entry.isIntersecting)).observe(form.querySelector('.urban-summary'));
  // The summary stays on the screen while choosing. Near the end of the page there is less room, so the picture gets smaller and nothing is hidden
  const summary = form.querySelector('.urban-summary');
  const lineList = form.querySelector('.urban-lines');
  const wide = matchMedia('(min-width:1001px)');
  const fit = () => {
    picture.style.maxWidth = summary.style.maxHeight = '';
    if (!wide.matches) return;
    const top = parseFloat(getComputedStyle(summary).top);
    const room = Math.min(form.getBoundingClientRect().bottom, innerHeight - 12) - top;
    const others = summary.offsetHeight - picture.offsetHeight - lineList.offsetHeight + lineList.scrollHeight;
    const width = Math.max(96, (room - others) * picture.offsetWidth / picture.offsetHeight);
    summary.style.maxHeight = `${Math.floor(room)}px`; // a long list of parts scrolls inside the card, the total and the button stay
    if (width < picture.offsetWidth) picture.style.maxWidth = `${Math.floor(width)}px`;
  };
  let planned = 0;
  const plan = () => { cancelAnimationFrame(planned); planned = requestAnimationFrame(fit); };
  for (const event of ['scroll', 'resize']) addEventListener(event, plan, { passive: true });
  new MutationObserver(plan).observe(lineList, { childList: true });
  new ResizeObserver(plan).observe(form.querySelector('.urban-errors'));
  form.addEventListener('change', refresh);
  refresh();
})();
