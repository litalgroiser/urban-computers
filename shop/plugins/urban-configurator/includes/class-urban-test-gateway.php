<?php
defined('ABSPATH') || exit;

/** Simulates a payment provider with three possible results. No money moves. */
class Urban_Test_Gateway extends WC_Payment_Gateway
{
    private const OUTCOMES = ['approved' => 'אושר', 'declined' => 'נדחה', 'no_response' => 'אין תשובה מספק התשלום'];

    public function __construct()
    {
        $this->id = 'urban_test';
        $this->title = 'תשלום בדיקה';
        $this->method_title = 'תשלום בדיקה';
        $this->method_description = 'לבדיקות בלבד. לא מחייב כרטיס ולא מעביר כסף.';
        $this->has_fields = true;
        $this->init_settings();
        $this->enabled = $this->get_option('enabled', 'no');
        add_filter('woocommerce_thankyou_order_received_text', [$this, 'received_text'], 10, 2);
    }

    public function payment_fields(): void
    {
        echo '<p><strong>לבדיקות בלבד. שום כסף לא עובר.</strong></p><p><label for="urban_outcome">מה יענה ספק התשלום?</label> <select id="urban_outcome" name="urban_outcome">';
        foreach (self::OUTCOMES as $value => $label) {
            printf('<option value="%s">%s</option>', esc_attr($value), esc_html($label));
        }
        echo '</select></p>';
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
        if (!isset(self::OUTCOMES[$outcome])) {
            wc_add_notice('צריך לבחור תוצאה לתשלום הבדיקה.', 'error');
            return ['result' => 'failure'];
        }
        $transaction = 'TEST-' . wp_generate_uuid4();
        $attempts[] = ['transaction_id' => $transaction, 'status' => $outcome, 'amount' => $order->get_total(), 'at' => gmdate('c')];
        $order->update_meta_data('urban_payment_attempts', $attempts);
        $order->save();

        if ($outcome === 'declined') {
            $order->update_status('failed', 'תשלום בדיקה: נדחה.');
            wc_add_notice('התשלום נדחה. אפשר לנסות שוב.', 'error');
            return ['result' => 'failure'];
        }
        if ($outcome === 'no_response') {
            $order->update_status('pending', 'תשלום בדיקה: אין תשובה. לא לחייב שוב לפני בדיקה מול הספק.');
        } else {
            $order->payment_complete($transaction);
        }
        WC()->cart?->empty_cart();
        return $done;
    }

    public function received_text($text, $order)
    {
        return $order && $order->get_payment_method() === $this->id && $order->has_status('pending')
            ? 'ההזמנה נשמרה, אבל עוד לא קיבלנו אישור על התשלום. אין צורך לשלם שוב. נעדכן אחרי שנבדוק.' : $text;
    }
}
