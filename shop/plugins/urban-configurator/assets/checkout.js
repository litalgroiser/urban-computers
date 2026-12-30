// The demo card, and a popup for everything that stops an order: the card, the customer details or the card company.
jQuery(($) => {
  const el = (id) => document.getElementById(id);
  const digits = (value) => value.replace(/\D/g, '');
  const APPROVED = '4242 4242 4242 4242';
  const FIELDS = ['urban_number', 'urban_holder', 'urban_expiry', 'urban_cvc'];
  let typed = {};
  const remember = () => { typed = Object.fromEntries(FIELDS.map((id) => [id, el(id)?.value])); };
  const refusal = () => [...document.querySelectorAll('.urban-refusals button')].find((b) => b.dataset.number === el('urban_number')?.value);

  const use = (number, expiry) => { el('urban_number').value = number; el('urban_expiry').value = expiry; remember(); mark(); };
  const goodCard = () => use(APPROVED, '12/30');
  // A second click on the same button brings the good card back
  $(document.body).on('click', '.urban-refusals button', (e) => (e.target === refusal() ? goodCard() : use(e.target.dataset.number, e.target.dataset.expiry)));
  const mark = () => { for (const b of document.querySelectorAll('.urban-refusals button')) b.setAttribute('aria-pressed', String(b === refusal())); };
  $(document.body).on('input', '#urban_number', (e) => { e.target.value = digits(e.target.value).slice(0, 16).replace(/(.{4})(?=.)/g, '$1 '); mark(); });
  $(document.body).on('input', '#urban_expiry', (e) => { e.target.value = digits(e.target.value).slice(0, 4).replace(/^(..)(?=.)/, '$1/'); });
  $(document.body).on('input', '#urban_cvc', (e) => { e.target.value = digits(e.target.value); });
  $(document.body).on('input', '.urban-card input', remember);
  // Choosing an answer at the side brings back the good card
  $(document.body).on('change', '[name=urban_answer]', () => { if (refusal()) goodCard(); });
  // WooCommerce draws the payment part again after an address change
  $(document.body).on('updated_checkout', () => { for (const id of FIELDS) if (typed[id] !== undefined && el(id)) el(id).value = typed[id]; mark(); });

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
    const refused = refusal();
    const wrong = [];
    if (!refused && el('urban_number').value !== APPROVED) wrong.push(['urban_number', `אפשר לשלם כאן רק בכרטיס דמה, למשל ${APPROVED}.`]);
    if (!el('urban_holder').value.trim()) wrong.push(['urban_holder', 'חסר שם בעל הכרטיס.']);
    const [month, year] = el('urban_expiry').value.split('/').map(Number);
    if (!(month >= 1 && month <= 12 && el('urban_expiry').value.length === 5)) wrong.push(['urban_expiry', 'התוקף צריך להיות חודש ושנה, למשל 12/30.']);
    else if (refused?.dataset.code !== 'expired_card' && new Date(2000 + year, month, 1) <= new Date()) wrong.push(['urban_expiry', 'התוקף של הכרטיס עבר.']);
    if (el('urban_cvc').value.length !== 3) wrong.push(['urban_cvc', 'קוד האבטחה צריך להיות 3 ספרות.']);
    el('urban_outcome').value = refused?.dataset.code ?? document.querySelector('[name=urban_answer]:checked').value;
    if (!wrong.length) return true;
    show('צריך לתקן את פרטי הכרטיס', wrong.map(([, text]) => text), 'ההזמנה עוד לא נשלחה.', 'לתיקון פרטי הכרטיס', el(wrong[0][0]));
    return false;
  };
  $('form.checkout').on('checkout_place_order_urban_test', cardIsFine);
  // Paying later for an order that was declined, from the account
  $('form#order_review').on('submit', (e) => { if (el('urban_outcome') && !cardIsFine()) { e.preventDefault(); e.stopImmediatePropagation(); } });

  // What the shop answered: a declined payment, a problem in the customer details, or something else
  const explain = (html) => {
    const items = [...new DOMParser().parseFromString(html ?? '', 'text/html').querySelectorAll('li')];
    const lines = items.map((li) => li.textContent.trim()).filter(Boolean);
    const field = items.map((li) => li.dataset.id && el(li.dataset.id)).find(Boolean);
    if (items.some((li) => li.dataset.id === 'urban_declined')) {
      show('התשלום נדחה', lines.map((line) => line.replace('התשלום נדחה. ', '')), 'לא חויבת, וההזמנה נשמרה. החזרנו את כרטיס הדמה התקין, ואפשר לשלוח שוב.', 'לניסיון נוסף', el('urban_number'));
      goodCard();
    } else if (field) show('צריך לתקן את פרטי הלקוח', lines, 'ההזמנה עוד לא נשלחה.', 'לתיקון הפרטים', field);
    else show('ההזמנה לא הושלמה', lines, '', 'הבנתי', null);
  };
  $(document.body).on('checkout_error', (e, html) => explain(html));
  const refusedLater = document.querySelector('form#order_review') && document.querySelector('.woocommerce-error');
  if (refusedLater) explain(refusedLater.outerHTML);

  // The card company did not answer. Shown once for an order, and the page itself says the same
  const noAnswer = document.querySelector('[data-no-answer]')?.dataset.noAnswer;
  if (noAnswer && !sessionStorage.getItem(`urban-no-answer-${noAnswer}`)) {
    sessionStorage.setItem(`urban-no-answer-${noAnswer}`, '1');
    show('אין תשובה מחברת האשראי', [`הזמנה ${noAnswer} נשמרה, אבל עוד לא ידוע אם התשלום עבר.`], 'אין צורך לשלם שוב. נבדוק מול חברת האשראי, וההזמנה תעבור למעבדה רק אחרי שהתשלום יאושר.', 'לפרטי ההזמנה', null);
  }
});
