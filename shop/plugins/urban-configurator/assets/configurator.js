// Helps the customer choose. Prices and rules come from the server, which checks again on submit and at checkout.
(() => {
  const form = document.querySelector('form.urban');
  if (!form) return;
  const errors = form.querySelector('.urban-errors');
  const total = form.querySelector('.urban-total');
  const submit = form.querySelector('[name=urban_add]');
  const money = (n) => `${n.toLocaleString('he-IL')} ₪`;
  let latest = 0;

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
    } catch {
      if (mine !== latest) return;
      total.textContent = 'לא הצלחנו לעדכן את המחיר. הבחירה תיבדק כשתוסיפו לסל.';
      submit.disabled = false;
    }
  }
  form.addEventListener('change', refresh);
  refresh();
})();
