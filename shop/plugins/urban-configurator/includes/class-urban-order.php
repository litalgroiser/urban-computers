<?php
defined('ABSPATH') || exit;

/** What a customer sees after the order: the "order received" page, the order in the account and the mail. Only looks, no order data changes. */
class Urban_Order
{
    private const STEPS = ['הזמנת רכיבים', 'הרכבה', 'בדיקה', 'משלוח'];
    private const RECEIVED = ['customer_processing_order', 'customer_on_hold_order'];

    public static function init(): void
    {
        add_action('woocommerce_before_thankyou', [self::class, 'thanks']);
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
        // The mail. PNG and JPG here, because some mail programs do not show WebP
        add_filter('woocommerce_email_order_items_args', fn ($args) => ['show_image' => true] + $args);
        add_filter('woocommerce_order_item_thumbnail', [self::class, 'mail_thumbnail'], 10, 2);
        add_action('woocommerce_email_header', [self::class, 'mail_opening'], 20, 2);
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

    public static function thanks($order_id): void
    {
        $order = wc_get_order($order_id);
        if (!$order || $order->has_status(['failed', 'cancelled'])) {
            return;
        }
        $builds = [];
        foreach ($order->get_items() as $item) {
            $builds[(string) $item->get_meta('build_ref')][self::code($item)] = $item->get_quantity();
        }
        $paid = $order->is_paid();
        ?>
<section class="urban-thanks">
  <div>
    <h2>תודה, <?php echo esc_html($order->get_billing_first_name()); ?>!</h2>
    <p><?php echo $paid ? 'התשלום אושר, וההזמנה עוברת למעבדה.' : 'ההזמנה נשמרה. היא תעבור למעבדה אחרי שהתשלום יאושר.'; ?></p>
    <ol><?php foreach (self::STEPS as $step) : ?><li><?php echo esc_html($step); ?></li><?php endforeach; ?></ol>
  </div>
  <div class="urban-builds"><?php foreach (array_slice($builds, 0, 3) as $parts) { echo Urban_Page::computer($parts); } // phpcs:ignore -- escaped inside ?></div>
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

    /** The picture and the next steps, at the top of the mail that says the order was received. */
    public static function mail_opening($heading, $email = null): void
    {
        if (!$email || !in_array($email->id, self::RECEIVED, true)) {
            return;
        }
        printf('<img src="%s" width="536" alt="מחשב פתוח עם כל הרכיבים שלו" style="display:block;width:100%%;max-width:536px;height:auto;border:0;border-radius:20px;margin:0 0 22px">', esc_url(self::mail_image('hero.jpg')));
        echo '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 26px"><tr>';
        foreach (self::STEPS as $i => $step) {
            printf('<td width="25%%" align="center" valign="top" style="padding:0 4px;text-align:center;font-size:14px;line-height:1.35;color:#0a0a0f"><table role="presentation" align="center" cellpadding="0" cellspacing="0" border="0" style="margin:0 auto 8px"><tr><td width="38" height="38" align="center" style="width:38px;height:38px;padding:0;border-radius:19px;background:#7c3aed;color:#ffffff;font-size:17px;font-weight:700;text-align:center">%d</td></tr></table>%s</td>', $i + 1, esc_html($step));
        }
        echo '</tr></table>';
    }
}
