<?php
/**
 * Plugin Name: Urban configurator
 * Description: Build a computer by the rules in rules/catalog.json. Includes a test payment method and the rule-hold order status.
 * Version: 1.0.0
 * Requires Plugins: woocommerce
 */
defined('ABSPATH') || exit;

require __DIR__ . '/includes/class-urban-rules.php';
require __DIR__ . '/includes/class-urban-cart.php';
require __DIR__ . '/includes/class-urban-page.php';
require __DIR__ . '/includes/class-urban-theme.php';
require __DIR__ . '/includes/class-urban-order.php';

add_action('before_woocommerce_init', function () {
    if (class_exists(\Automattic\WooCommerce\Utilities\FeaturesUtil::class)) {
        \Automattic\WooCommerce\Utilities\FeaturesUtil::declare_compatibility('custom_order_tables', __FILE__, true);
    }
});

add_action('plugins_loaded', function () {
    if (!class_exists('WooCommerce')) {
        return;
    }
    require __DIR__ . '/includes/class-urban-test-gateway.php';
    add_filter('woocommerce_payment_gateways', fn ($list) => [...$list, 'Urban_Test_Gateway']);
    Urban_Cart::init();
    Urban_Page::init();
    Urban_Theme::init();
    Urban_Order::init();
    if (defined('WP_CLI') && WP_CLI) {
        require __DIR__ . '/includes/class-urban-cli.php';
        WP_CLI::add_command('urban', 'Urban_CLI');
    }
});

// After a partial refund the lab waits. Finance releases it from the order screen, once per refund.
add_filter('woocommerce_order_actions', function ($actions, $order = null) {
    if ($order && !$order->has_status(['refunded', 'cancelled']) && count($order->get_refunds()) > (int) $order->get_meta('urban_resume_lab')) {
        $actions['urban_resume_lab'] = 'כספים: להמשיך במעבדה אחרי החזר חלקי';
    }
    return $actions;
}, 10, 2);
add_action('woocommerce_order_action_urban_resume_lab', function ($order) {
    $order->update_meta_data('urban_resume_lab', count($order->get_refunds()));
    $order->add_order_note('כספים אישרו להמשיך במעבדה אחרי החזר חלקי.', false, true);
    $order->save();
});

// "on-hold" means waiting for payment in WooCommerce, so a broken rule gets its own status.
add_filter('woocommerce_register_shop_order_post_statuses', function ($statuses) {
    $statuses['wc-rule-hold'] = [
        'label' => 'נעצרה בבדיקה',
        'public' => false,
        'exclude_from_search' => false,
        'show_in_admin_all_list' => true,
        'show_in_admin_status_list' => true,
        'label_count' => _n_noop('נעצרה בבדיקה (%s)', 'נעצרו בבדיקה (%s)'),
    ];
    return $statuses;
});
// A rep must be able to fix the order while it is held
add_filter('wc_order_is_editable', fn ($editable, $order) => $editable || $order->has_status('rule-hold'), 10, 2);
add_filter('wc_order_statuses', fn ($s) => $s + ['wc-rule-hold' => 'נעצרה בבדיקה']);
