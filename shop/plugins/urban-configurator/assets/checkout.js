// The demo card form, and a popup that says why an order did not go through.
jQuery(($) => {
  const el = (id) => document.getElementById(id);
  const FIELDS = ['urban_outcome', 'urban_number', 'urban_holder', 'urban_expiry', 'urban_cvc'];
  const digits = (value) => value.replace(/\D/g, '');
  let typed = {};

  const fill = () => {
    const card = el('urban_outcome').selectedOptions[0].dataset;
    el('urban_number').value = card.number;
    el('urban_expiry').value = card.expiry;
  };
  const remember = () => { typed = Object.fromEntries(FIELDS.map((id) => [id, el(id)?.value])); };

  $(document.body).on('change', '#urban_outcome', () => { fill(); remember(); });
  $(document.body).on('input', '#urban_number', (e) => {
    e.target.value = digits(e.target.value).slice(0, 16).replace(/(.{4})(?=.)/g, '$1 ');
    const known = [...el('urban_outcome').options].find((o) => o.dataset.number === e.target.value);
    if (known) el('urban_outcome').value = known.value;
  });
  $(document.body).on('input', '#urban_expiry', (e) => { e.target.value = digits(e.target.value).slice(0, 4).replace(/^(..)(?=.)/, '$1/'); });
  $(document.body).on('input', '#urban_cvc', (e) => { e.target.value = digits(e.target.value); });
  $(document.body).on('input', '.urban-card input', remember);
  // WooCommerce draws the payment part again after an address change
  $(document.body).on('updated_checkout', () => { for (const id of FIELDS) if (typed[id] !== undefined && el(id)) el(id).value = typed[id]; });

  const popup = document.createElement('dialog');
  popup.className = 'urban-popup';
  popup.setAttribute('aria-labelledby', 'urban-popup-title');
  popup.innerHTML = '<span aria-hidden="true">!</span><h2 id="urban-popup-title"></h2><ul></ul><p></p><form method="dialog"><button class="button alt"></button></form>';
  document.body.append(popup);
  let next = null;
  popup.addEventListener('close', () => { next?.focus(); next?.scrollIntoView({ block: 'center' }); });
  const show = (title, lines, help, button, target) => {
    popup.querySelector('h2').textContent = title;
    popup.querySelector('ul').replaceChildren(...lines.map((line) => Object.assign(document.createElement('li'), { textContent: line })));
    popup.querySelector('p').textContent = help;
    popup.querySelector('button').textContent = button;
    next = target;
    if (!popup.open) popup.showModal();
  };

  // Checked here, before anything is sent. A number that is not a demo card stops here
  const cardIsFine = () => {
    const chosen = el('urban_outcome').selectedOptions[0];
    const wrong = [];
    if (el('urban_number').value !== chosen.dataset.number) wrong.push(['urban_number', 'אפשר לשלם כאן רק באחד מכרטיסי הדמה שברשימה.']);
    if (!el('urban_holder').value.trim()) wrong.push(['urban_holder', 'חסר שם בעל הכרטיס.']);
    const [month, year] = el('urban_expiry').value.split('/').map(Number);
    if (!(month >= 1 && month <= 12 && el('urban_expiry').value.length === 5)) wrong.push(['urban_expiry', 'התוקף צריך להיות חודש ושנה, למשל 12/30.']);
    else if (chosen.value !== 'expired_card' && new Date(2000 + year, month, 1) <= new Date()) wrong.push(['urban_expiry', 'התוקף של הכרטיס עבר.']);
    if (el('urban_cvc').value.length !== 3) wrong.push(['urban_cvc', 'קוד האבטחה צריך להיות 3 ספרות.']);
    if (!wrong.length) return true;
    show('צריך לתקן את פרטי הכרטיס', wrong.map(([, text]) => text), 'ההזמנה עוד לא נשלחה.', 'לתיקון הפרטים', el(wrong[0][0]));
    return false;
  };
  $('form.checkout').on('checkout_place_order_urban_test', cardIsFine);
  // Paying later for an order that was declined, from the account
  $('form#order_review').on('submit', (e) => { if (el('urban_outcome') && !cardIsFine()) { e.preventDefault(); e.stopImmediatePropagation(); } });

  // What the shop answered: a declined payment, missing contact details, or another problem
  const explain = (html) => {
    const items = [...new DOMParser().parseFromString(html ?? '', 'text/html').querySelectorAll('li')];
    const lines = items.map((li) => li.textContent.trim()).filter(Boolean);
    const field = items.map((li) => li.dataset.id && el(li.dataset.id)).find(Boolean);
    if (items.some((li) => li.dataset.id === 'urban_declined')) {
      show('התשלום נדחה', lines.map((line) => line.replace('התשלום נדחה. ', '')), 'לא חויבת, וההזמנה נשמרה. אפשר לנסות כרטיס אחר.', 'לניסיון נוסף', el('urban_outcome'));
    } else if (field) show('חסרים פרטים בהזמנה', lines, 'ההזמנה עוד לא נשלחה.', 'לתיקון הפרטים', field);
    else show('ההזמנה לא הושלמה', lines, '', 'הבנתי', null);
  };
  $(document.body).on('checkout_error', (e, html) => explain(html));
  const refused = document.querySelector('form#order_review') && document.querySelector('.woocommerce-error');
  if (refused) explain(refused.outerHTML);
});
