<?php
defined('ABSPATH') || exit;

/** Shop setup steps that need PHP. Called by shop/setup.sh. */
class Urban_CLI
{
    /** Products, pages, menu, shipping, API key and webhooks. Safe to run again. */
    public function setup(): void
    {
        wp_set_current_user(get_user_by('login', 'admin')->ID);
        $this->products();
        $this->pages();
        $this->shipping();
        $this->api_key();
        $this->webhooks();
    }

    private function products(): void
    {
        $catalog = Urban_Rules::catalog();
        foreach ($catalog['bases'] + $catalog['components'] as $code => $c) {
            $product = wc_get_product(wc_get_product_id_by_sku($code)) ?: new WC_Product_Simple();
            $product->set_sku($code);
            $product->set_name($c['name']);
            $product->set_regular_price((string) ($c['price'] ?? 0)); // the warranty price is calculated in the cart
            $product->set_status('publish');
            $product->set_catalog_visibility('hidden');
            $product->set_virtual(in_array($c['kind'] ?? 'base', ['service', 'license', 'warranty'], true));
            $product->save();
        }
    }

    private function page(string $slug, string $title, string $content): int
    {
        $page = get_page_by_path($slug);
        return wp_insert_post(['ID' => $page->ID ?? 0, 'post_type' => 'page', 'post_status' => 'publish', 'post_name' => $slug,
            'post_title' => $title, 'post_content' => $content, 'comment_status' => 'closed'], true);
    }

    private function pages(): void
    {
        $home = $this->page('build', 'הרכבת מחשב', '[urban_configurator]');
        // Classic cart and checkout: the test payment method and our hooks work there without extra code
        $cart = $this->page('cart', 'סל', '[woocommerce_cart]');
        $checkout = $this->page('checkout', 'קופה', '[woocommerce_checkout]');
        update_option('woocommerce_myaccount_page_id', $this->page('my-account', 'החשבון שלי', '[woocommerce_my_account]'));
        update_option('woocommerce_cart_page_id', $cart);
        update_option('woocommerce_checkout_page_id', $checkout);
        update_option('show_on_front', 'page');
        update_option('page_on_front', $home);

        $menu = wp_get_nav_menu_object('urban');
        if (!$menu) {
            $id = wp_create_nav_menu('urban');
            foreach ([$home, $cart, $checkout] as $page) {
                wp_update_nav_menu_item($id, 0, ['menu-item-object-id' => $page, 'menu-item-object' => 'page', 'menu-item-type' => 'post_type', 'menu-item-status' => 'publish']);
            }
            set_theme_mod('nav_menu_locations', ['primary' => $id, 'handheld' => $id]);
        }
    }

    private function shipping(): void
    {
        $zone = new WC_Shipping_Zone(0);
        if (!$zone->get_shipping_methods()) {
            $zone->add_shipping_method('free_shipping');
        }
    }

    private function api_key(): void
    {
        global $wpdb;
        $table = $wpdb->prefix . 'woocommerce_api_keys';
        $row = ['user_id' => get_current_user_id(), 'description' => 'urban-n8n', 'permissions' => 'read_write',
            'consumer_key' => wc_api_hash(getenv('WC_API_KEY')), 'consumer_secret' => getenv('WC_API_SECRET'), 'truncated_key' => substr(getenv('WC_API_KEY'), -7)];
        $id = $wpdb->get_var("SELECT key_id FROM $table WHERE description = 'urban-n8n'");
        if (($id ? $wpdb->update($table, $row, ['key_id' => $id]) : $wpdb->insert($table, $row)) === false) {
            WP_CLI::error('The WooCommerce API key was not saved.');
        }
    }

    /** New webhooks start paused. WooCommerce would disable them if n8n is not listening yet. */
    private function webhooks(): void
    {
        $store = WC_Data_Store::load('webhook');
        $existing = array_map('wc_get_webhook', $store->search_webhooks(['limit' => -1]));
        foreach (['order.created', 'order.updated'] as $topic) {
            $hook = array_values(array_filter($existing, fn ($w) => $w->get_name() === "urban $topic"))[0] ?? null;
            if (!$hook) {
                $hook = new WC_Webhook();
                $hook->set_name("urban $topic");
                $hook->set_status('paused');
            }
            $hook->set_user_id(get_current_user_id());
            $hook->set_topic($topic);
            $hook->set_delivery_url('http://n8n:5678/webhook/woo-order');
            $hook->set_secret(getenv('WC_WEBHOOK_SECRET'));
            $hook->set_api_version('wp_api_v3');
            $hook->save();
        }
    }

    /**
     * Turns the order webhooks on or off.
     *
     * ## OPTIONS
     * <status>
     * : active or paused
     */
    public function webhooks_status(array $args): void
    {
        foreach (WC_Data_Store::load('webhook')->search_webhooks(['limit' => -1]) as $id) {
            $hook = wc_get_webhook($id);
            if (str_starts_with($hook->get_name(), 'urban ')) {
                $hook->set_status($args[0] === 'active' ? 'active' : 'paused');
                $hook->set_failure_count(0);
                $hook->save();
            }
        }
        $this->status();
    }

    /** Short summary, without secrets. */
    public function status(): void
    {
        $catalog = Urban_Rules::catalog();
        $missing = array_filter(array_keys($catalog['bases'] + $catalog['components']), fn ($c) => !wc_get_product_id_by_sku($c));
        $hooks = array_map('wc_get_webhook', WC_Data_Store::load('webhook')->search_webhooks(['limit' => -1]));
        WP_CLI::log('WordPress ' . get_bloginfo('version') . ', WooCommerce ' . WC()->version . ', ' . get_locale() . ', ' . get_woocommerce_currency());
        WP_CLI::log('products missing: ' . (implode(', ', $missing) ?: 'none'));
        WP_CLI::log('payment methods: ' . implode(', ', array_keys(array_filter(WC()->payment_gateways()->payment_gateways(), fn ($g) => $g->enabled === 'yes'))));
        WP_CLI::log('webhooks: ' . implode(', ', array_map(fn ($w) => $w->get_topic() . '=' . $w->get_status(), $hooks)));
    }
}
