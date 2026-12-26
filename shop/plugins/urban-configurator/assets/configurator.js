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

  // The drawing only shows what is chosen or already inside the base model
  function draw() {
    const base = form.querySelector('[data-base]:has(input:checked)');
    const included = base.dataset.included.split(' ');
    const has = (code) => included.includes(code) || Boolean(form.querySelector(`[data-code="${code}"] input:checked`));
    const light = (selector, on) => picture.querySelector(selector).classList.toggle('on', on);
    light('.gpu', has('GPU-MID') || has('GPU-HIGH'));
    picture.querySelector('.gpu').classList.toggle('strong', has('GPU-HIGH'));
    light('.psu', has('PSU-750'));
    light('.tubes', has('COOL-LIQ'));
    for (const disk of picture.querySelectorAll('[data-part]')) disk.classList.toggle('on', has(disk.dataset.part));
    const extra = form.querySelector('[data-code][data-ram]');
    const sticks = Number(base.dataset.ram) / Number(extra.dataset.ram) + Number(extra.querySelector('select').value);
    picture.querySelectorAll('.ram .part').forEach((stick, i) => stick.classList.toggle('on', i < sticks));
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
  // On a phone the summary is far below, so the total stays at the bottom until the summary is on the screen
  mobile.hidden = false;
  new IntersectionObserver(([entry]) => mobile.classList.toggle('is-away', entry.isIntersecting)).observe(form.querySelector('.urban-summary'));
  form.addEventListener('change', refresh);
  refresh();
})();
