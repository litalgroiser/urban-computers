<?php
defined('ABSPATH') || exit;

/** What a customer sees after the order: the "order received" page, the order in the account and the mail. Only looks, no order data changes. */
class Urban_Order
{
    private const STEPS = ['הזמנת רכיבים', 'הרכבה', 'בדיקה', 'משלוח'];
    private const RECEIVED = ['customer_processing_order', 'customer_on_hold_order'];
    private const DELIVERY = 'המשלוח יגיע עד 7 ימי עסקים.';
    private static bool $received_mail = false; // true while the "order received" mail is being written

    public static function init(): void
    {
        add_action('woocommerce_before_thankyou', [self::class, 'thanks']);
        add_filter('woocommerce_endpoint_order-received_title', [self::class, 'title']);
        add_filter('woocommerce_order_item_class', fn ($class, $item) => $class . match (true) {
            !self::code($item) => '',
            Urban_Rules::is_base(self::code($item)) => ' urban-base',
            default => ' urban-part',
        }, 10, 2);
        add_action('woocommerce_order_details_before_order_table_items', fn () => add_filter('woocommerce_order_item_name', [self::class, 'name_with_picture'], 10, 2));
        add_action('woocommerce_order_details_after_order_table_items', function () {
            remove_filter('woocommerce_order_item_name', [self::class, 'name_with_picture']);
            add_filter('woocommerce_get_formatted_order_total', [self::class, 'mark_total']); // the totals are printed right after the items
        });
        add_action('woocommerce_order_details_after_order_table', fn () => remove_filter('woocommerce_get_formatted_order_total', [self::class, 'mark_total']));
        add_filter('woocommerce_my_account_my_orders_actions', [self::class, 'actions'], 10, 2);
        add_action('woocommerce_my_account_my_orders_column_order-status', function ($order) {
            [$text, $colour] = self::status($order);
            printf('<span class="urban-badge" data-colour="%s">%s</span>', esc_attr($colour), esc_html($text));
        });
        // The first page of the account shows the customer's own orders instead of a general text
        add_filter('wc_get_template', fn ($file, $name) => $name === 'myaccount/dashboard.php' ? plugin_dir_path(__DIR__) . 'templates/dashboard.php' : $file, 10, 2);
        add_filter('woocommerce_checkout_required_field_notice', fn ($notice) => str_replace('חיוב ', '', $notice)); // "phone", not "billing phone"
        add_action('woocommerce_after_checkout_validation', function ($data, WP_Error $errors) {
            foreach (['billing_email' => 'כתובת המייל לא תקינה. צריך כתובת כמו name@example.com.', 'billing_phone' => 'מספר הטלפון לא תקין. צריך מספר כמו 050-1234567.'] as $field => $message) {
                if ($errors->get_error_message("{$field}_validation")) {
                    $errors->remove("{$field}_validation");
                    $errors->add("{$field}_validation", $message, ['id' => $field]);
                }
            }
        }, 10, 2);
        // The mail. PNG and JPG here, because some mail programs do not show WebP
        add_filter('woocommerce_email_order_items_args', fn ($args) => ['show_image' => true] + $args);
        add_filter('woocommerce_order_item_thumbnail', [self::class, 'mail_thumbnail'], 10, 2);
        add_action('woocommerce_email_header', [self::class, 'mail_opening'], 20, 2);
        add_action('woocommerce_email_footer', function () { self::$received_mail = false; });
        add_filter('gettext_woocommerce', fn ($text, $source) => self::$received_mail && $source === 'Here’s a reminder of what you’ve ordered:' ? '' : $text, 10, 2);
        add_filter('woocommerce_get_order_item_totals', [self::class, 'shipping_row']);
    }

    private static function code($item): string
    {
        $product = $item instanceof WC_Order_Item_Product ? $item->get_product() : null;
        return $product ? (string) $product->get_sku() : '';
    }

    public static function mark_total(string $total): string
    {
        return '<span class="urban-total">' . $total . '</span>';
    }

    public static function name_with_picture(string $name, $item): string
    {
        return Urban_Page::image(self::code($item), 480, 384) . $name;
    }

    /** An order that was not paid yet must not look like a finished one. */
    public static function title(string $title): string
    {
        $order = wc_get_order(absint(get_query_var('order-received')));
        $key = sanitize_text_field(wp_unslash($_GET['key'] ?? ''));
        return $order && hash_equals($order->get_order_key(), $key) && $order->has_status(['pending', 'on-hold']) ? 'ההזמנה ממתינה לתשלום' : $title;
    }

    /** No second payment and no cancelling while the provider did not answer: the card may already have been charged. */
    public static function actions(array $actions, WC_Order $order): array
    {
        $attempts = $order->get_meta('urban_payment_attempts') ?: [];
        if ($order->has_status('pending') && $attempts && end($attempts)['status'] === 'no_response') {
            unset($actions['pay'], $actions['cancel']);
        }
        $names = ['pay' => 'לתשלום', 'view' => 'לפרטים', 'cancel' => 'לביטול ההזמנה'];
        foreach (array_intersect_key($names, $actions) as $key => $name) {
            $actions[$key]['name'] = $name;
        }
        return $actions;
    }

    /** Pictures of the computers in an order. */
    public static function computers(WC_Order $order, int $limit): string
    {
        $builds = [];
        foreach ($order->get_items() as $item) {
            $builds[(string) $item->get_meta('build_ref')][self::code($item)] = $item->get_quantity();
        }
        return implode('', array_map([Urban_Page::class, 'computer'], array_slice(array_values($builds), 0, $limit)));
    }

    /** The order status in words for the customer. @return array{string, string} text and colour */
    public static function status(WC_Order $order): array
    {
        return match ($order->get_status()) {
            'processing' => ['שולמה, בטיפול', 'good'],
            'completed' => ['הושלמה', 'good'],
            'pending', 'on-hold' => ['ממתינה לתשלום', 'wait'],
            'failed' => ['התשלום נדחה', 'bad'],
            'rule-hold' => ['בבדיקה של נציג', 'wait'],
            'refunded' => ['בוצע החזר', 'plain'],
            'cancelled' => ['בוטלה', 'plain'],
            default => [wc_get_order_status_name($order->get_status()), 'plain'],
        };
    }

    public static function thanks($order_id): void
    {
        $order = wc_get_order($order_id);
        if (!$order || $order->has_status(['failed', 'cancelled'])) {
            return;
        }
        $waiting = match (true) {
            !$order->has_status(['pending', 'on-hold']) => '',
            $order->get_payment_method() === 'bacs' => 'ההזמנה תעבור למעבדה אחרי שההעברה הבנקאית תגיע.',
            default => 'עוד לא קיבלנו אישור על התשלום. אין צורך לשלם שוב. ההזמנה תעבור למעבדה אחרי שהתשלום יאושר.',
        };
        ?>
<section class="urban-thanks">
  <div>
    <?php if ($waiting) : ?>
    <h2>שמרנו את ההזמנה</h2>
    <p class="urban-waiting"><?php echo esc_html($waiting); ?></p>
    <?php else : ?>
    <h2>תודה, <?php echo esc_html($order->get_billing_first_name()); ?>!</h2>
    <p>ההזמנה עוברת למעבדה.</p>
    <ol><?php foreach (self::STEPS as $i => $step) : ?><li<?php echo $i ? '' : ' aria-current="step"'; // a new order is always at the first step ?>><?php echo esc_html($step); ?></li><?php endforeach; ?></ol>
    <?php endif; ?>
  </div>
  <div class="urban-builds"><?php echo self::computers($order, 3); // phpcs:ignore -- escaped inside ?></div>
</section>
        <?php
    }

    private static function mail_image(string $file): string
    {
        return is_file(plugin_dir_path(__DIR__) . "assets/3d/mail/{$file}") ? plugin_dir_url(__DIR__) . "assets/3d/mail/{$file}" : '';
    }

    public static function mail_thumbnail(string $html, $item): string
    {
        $url = self::mail_image(self::code($item) . '.png');
        return $url ? sprintf('<img src="%s" width="72" height="58" alt="" style="display:block;border:0;margin:0">', esc_url($url)) : '';
    }

    /** WooCommerce prints free shipping twice in a mail: the name of the method, and "free". Here it is printed once. */
    public static function shipping_row(array $rows): array
    {
        if (isset($rows['shipping']['meta']) && $rows['shipping']['meta'] === $rows['shipping']['value']) {
            unset($rows['shipping']['meta']);
        }
        if (isset($rows['shipping']) && self::$received_mail) {
            $rows['shipping']['value'] .= '<br><small>' . self::DELIVERY . '</small>';
        }
        return $rows;
    }

    /** The picture at the top of the mail that says the order was received. */
    public static function mail_opening($heading, $email = null): void
    {
        self::$received_mail = $email && in_array($email->id, self::RECEIVED, true);
        if (!self::$received_mail) {
            return;
        }
        printf('<img src="%s" width="536" alt="מחשב פתוח עם כל הרכיבים שלו" style="display:block;width:100%%;max-width:536px;height:auto;border:0;border-radius:20px;margin:0 0 22px">', esc_url(self::mail_image('hero.jpg')));
    }
}
