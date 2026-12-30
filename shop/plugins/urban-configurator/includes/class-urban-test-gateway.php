<?php
defined('ABSPATH') || exit;

/** Simulates a card payment with demo cards only. No money moves, and the card fields have no name, so a card number never leaves the browser. */
class Urban_Test_Gateway extends WC_Payment_Gateway
{
    // Well-known test numbers that do not belong to anyone. A code with a reason is a declined payment
    private const CARDS = [
        'approved' => ['כרטיס תקין: התשלום עובר', '4242 4242 4242 4242', ''],
        'insufficient_funds' => ['אין מספיק מסגרת', '4000 0000 0000 9995', 'אין מספיק מסגרת בכרטיס האשראי.'],
        'expired_card' => ['פג תוקף', '4000 0000 0000 0069', 'התוקף של כרטיס האשראי עבר.'],
        'wrong_cvc' => ['קוד אבטחה שגוי', '4000 0000 0000 0127', 'קוד האבטחה (CVV) של כרטיס האשראי שגוי.'],
        'wrong_details' => ['פרטי הלקוח לא תואמים', '4000 0000 0000 0010', 'פרטי איש הקשר בהזמנה לא תואמים לפרטים שרשומים בחברת האשראי.'],
        'declined' => ['סירוב בלי סיבה', '4000 0000 0000 0002', 'חברת האשראי לא אישרה את העסקה, ולא מסרה סיבה.'],
    ];

    public function __construct()
    {
        $this->id = 'urban_test';
        $this->title = 'כרטיס אשראי (דמה)';
        $this->method_title = 'תשלום בדיקה';
        $this->method_description = 'לבדיקות בלבד. לא מחייב כרטיס ולא מעביר כסף.';
        $this->has_fields = true;
        $this->init_settings();
        $this->enabled = $this->get_option('enabled', 'no');
        add_filter('woocommerce_thankyou_order_received_text', [$this, 'received_text'], 10, 2);
    }

    public function payment_fields(): void
    {
        ?>
<p class="urban-demo"><strong>כרטיסי דמה, לטובת הבדיקה בלבד.</strong> שום כסף לא עובר. אין להקליד כרטיס אמיתי: הוא לא יתקבל, ומספר הכרטיס לא נשלח ולא נשמר.</p>
<fieldset class="urban-card">
<legend class="screen-reader-text">פרטי כרטיס הדמה</legend>
<p class="urban-field"><label for="urban_number">מספר כרטיס</label><input id="urban_number" type="text" inputmode="numeric" maxlength="19" autocomplete="off" dir="ltr" value="4242 4242 4242 4242"></p>
<p class="urban-field"><label for="urban_holder">שם בעל הכרטיס</label><input id="urban_holder" type="text" autocomplete="off" value="ישראל ישראלי"></p>
<p class="urban-field"><label for="urban_expiry">תוקף</label><input id="urban_expiry" type="text" inputmode="numeric" maxlength="5" placeholder="MM/YY" autocomplete="off" dir="ltr" value="12/30"></p>
<p class="urban-field"><label for="urban_cvc">קוד אבטחה (CVV)</label><input id="urban_cvc" type="text" inputmode="numeric" maxlength="3" autocomplete="off" dir="ltr" value="123"></p>
</fieldset>
<details class="urban-refusals"><summary>לבדוק תשלום שנדחה</summary>
<p>לחיצה ממלאת כרטיס דמה שחברת האשראי דוחה:</p>
<?php foreach (array_filter(self::CARDS, fn ($card) => $card[2] !== '') as $code => [$label, $number]) {
    printf('<button type="button" data-code="%s" data-number="%s" data-expiry="%s">%s</button> ', esc_attr($code), esc_attr($number), $code === 'expired_card' ? '01/24' : '12/30', esc_html($label));
} ?></details>
        <?php
        if (is_wc_endpoint_url('order-pay')) {
            self::answer(); // paying later from the account: there is no order summary with this choice on that page
        }
    }

    /** What the pretended card company answers. */
    public static function answer(): void
    {
        ?>
<fieldset class="urban-answer">
<legend>מה תענה חברת האשראי? <small>לבדיקה בלבד</small></legend>
<label><input type="radio" name="urban_answer" value="approved" checked> הכול תקין, התשלום עובר</label>
<label><input type="radio" name="urban_answer" value="no_response"> אין תשובה מחברת האשראי</label>
<input type="hidden" id="urban_outcome" name="urban_outcome" value="approved">
</fieldset>
        <?php
    }

    /** Runs before an order is created. Without an answer from the card company no order is saved, and the customer stays at the checkout. */
    public function validate_fields(): bool
    {
        if (sanitize_key(wp_unslash($_POST['urban_outcome'] ?? '')) !== 'no_response') {
            return true;
        }
        wc_add_notice('אין תשובה מחברת האשראי.', 'error', ['id' => 'urban_no_answer']);
        return false;
    }

    public function process_payment($order_id)
    {
        $order = wc_get_order($order_id);
        $done = ['result' => 'success', 'redirect' => $this->get_return_url($order)];
        if ($order->is_paid()) {
            return $done; // double click: never charge again
        }
        $attempts = $order->get_meta('urban_payment_attempts') ?: [];
        if ($attempts && end($attempts)['status'] === 'no_response') {
            wc_add_notice('עוד לא קיבלנו תשובה על התשלום הקודם. כדי לא לחייב פעמיים, נבדוק אותו לפני ניסיון נוסף.', 'error');
            return ['result' => 'failure'];
        }
        $outcome = sanitize_key(wp_unslash($_POST['urban_outcome'] ?? ''));
        if (!isset(self::CARDS[$outcome])) {
            wc_add_notice('צריך לבחור מה תענה חברת האשראי.', 'error');
            return ['result' => 'failure'];
        }
        $reason = self::CARDS[$outcome][2];
        $transaction = 'TEST-' . wp_generate_uuid4();
        $attempts[] = ['transaction_id' => $transaction, 'status' => $reason ? 'declined' : 'approved', 'reason' => $reason, 'amount' => $order->get_total(), 'at' => gmdate('c')];
        $order->update_meta_data('urban_payment_attempts', $attempts);
        $order->save();

        if ($reason) {
            $order->update_status('failed', "תשלום בדיקה: נדחה. {$reason}");
            wc_add_notice("התשלום נדחה. {$reason}", 'error', ['id' => 'urban_declined']);
            return ['result' => 'failure'];
        }
        $order->payment_complete($transaction);
        WC()->cart?->empty_cart();
        return $done;
    }

    public function received_text($text, $order)
    {
        return $order && $order->get_payment_method() === $this->id && $order->has_status('pending')
            ? 'ההזמנה נשמרה, אבל עוד לא קיבלנו אישור על התשלום. אין צורך לשלם שוב. נעדכן אחרי שנבדוק.' : $text;
    }
}
