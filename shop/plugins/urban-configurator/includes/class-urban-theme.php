<?php
defined('ABSPATH') || exit;

/** How the shop looks: styles, header and footer on top of the Storefront theme. No prices or rules here. */
class Urban_Theme
{
    public static function init(): void
    {
        add_action('wp', [self::class, 'replace_theme_parts']);
        add_action('wp_enqueue_scripts', function () {
            $file = 'assets/shop.css';
            wp_enqueue_style('urban-shop', plugin_dir_url(__DIR__) . $file, [], filemtime(plugin_dir_path(__DIR__) . $file));
            wp_dequeue_style('storefront-fonts'); // our fonts are served from the plugin
            wp_enqueue_script('wc-cart-fragments'); // keeps the number on the cart button up to date
            if (is_checkout()) {
                $file = 'assets/checkout.js';
                wp_enqueue_script('urban-checkout', plugin_dir_url(__DIR__) . $file, ['jquery'], filemtime(plugin_dir_path(__DIR__) . $file), true);
            }
        }, 100);
        // Checkout order: customer details, the card under them, and only the order at the side
        remove_action('woocommerce_checkout_order_review', 'woocommerce_checkout_payment', 20);
        add_action('woocommerce_checkout_after_customer_details', 'woocommerce_checkout_payment');
        add_action('woocommerce_checkout_order_review', [Urban_Test_Gateway::class, 'answer'], 20);
        add_filter('body_class', fn ($classes) => [...$classes, 'urban-shop']);
        // The logo in the browser tab, on the admin login page and in every mail the shop sends
        add_action('wp_head', [self::class, 'icon']);
        add_action('admin_head', [self::class, 'icon']);
        add_action('login_head', [self::class, 'icon']);
        add_action('login_enqueue_scripts', [self::class, 'login_style']);
        add_filter('login_headerurl', fn () => home_url('/'));
        add_filter('login_headertext', fn () => 'אורבן מחשבים');
        add_filter('woocommerce_email_styles', [self::class, 'email_style'], 20, 2);
        add_filter('woocommerce_add_to_cart_fragments', fn ($f) => $f + ['a.urban-cart-link' => self::cart_link()]);
        add_filter('the_title', fn ($title, $id = 0) => !is_admin() && $id && $id === wc_get_page_id('cart') ? 'הסל שלי' : $title, 10, 2);
        add_filter('woocommerce_price_trim_zeros', '__return_true'); // 5,900 and not 5,900.00
        add_filter('woocommerce_cart_item_thumbnail', fn ($html, $item) => isset($item['urban']) ? Urban_Page::image($item['urban']['code'], 480, 384) : $html, 10, 2);
        add_filter('woocommerce_return_to_shop_redirect', fn () => home_url('/'));
        add_filter('woocommerce_return_to_shop_text', fn () => 'מתחילים להרכיב');
        add_filter('woocommerce_account_menu_items', fn ($items) => array_diff_key($items, ['downloads' => 1])); // nothing here is a file
        // In the cart a computer stands out and its parts are listed under it
        add_filter('woocommerce_cart_item_class', fn ($class, $item) => isset($item['urban'])
            ? $class . (Urban_Rules::is_base($item['urban']['code']) ? ' urban-base' : ' urban-part') : $class, 10, 2);
    }

    public static function replace_theme_parts(): void
    {
        remove_all_actions('storefront_header');
        remove_all_actions('storefront_footer');
        remove_action('storefront_before_content', 'woocommerce_breadcrumb', 10);
        add_action('storefront_header', [self::class, 'header']);
        add_action('storefront_footer', [self::class, 'footer']);
        if (is_front_page()) {
            remove_action('storefront_page', 'storefront_page_header', 10); // the page has its own heading
        }
    }

    private static function asset(string $file): string
    {
        return plugin_dir_url(__DIR__) . 'assets/' . $file;
    }

    /** The logo mark and the name. The name is text, so it stays sharp and readable by screen readers. */
    private static function logo(string $tag, string $href = ''): string
    {
        return sprintf('<%1$s class="urban-logo"%2$s><img src="%3$s" alt="" width="38" height="38"><strong>אורבן <span>מחשבים</span></strong></%1$s>',
            $tag, $href ? ' href="' . esc_url($href) . '"' : '', esc_url(self::asset('brand/logo-mark.svg')));
    }

    public static function icon(): void
    {
        printf('<link rel="icon" type="image/svg+xml" href="%s">' . "\n", esc_url(self::asset('brand/logo-mark.svg')));
    }

    /** The WordPress login page in the shop colors, with our logo instead of the WordPress one */
    public static function login_style(): void
    {
        $file = 'assets/shop.css';
        wp_enqueue_style('urban-login', plugin_dir_url(__DIR__) . $file, [], filemtime(plugin_dir_path(__DIR__) . $file));
        wp_add_inline_style('urban-login', sprintf('.login h1 a{background-image:url(%s)}', esc_url(self::asset('brand/logo.png'))));
    }

    /**
     * Mail clients ignore most CSS, so this keeps to what they support: fonts with safe fallbacks, colors and corners.
     * Not bolder than 700: above it Windows picks Arial Black, which has no Hebrew letters.
     */
    public static function email_style(string $css, $email = null): string
    {
        // The number that ties parts to a computer is for the staff. A customer sees the computers one under the other
        $css .= $email && $email->is_customer_email() ? '.email-order-item-meta{display:none}' : '';
        return $css . '
#inner_wrapper{border:1px solid #e4d6fd;border-radius:24px!important}
#template_container{border:0!important;box-shadow:none!important}
#body_content hr{display:none}
.email-order-item-thumbnail{width:84px;padding-left:12px!important}
.urban-base>td{background:#f5f0ff}
.urban-base>td:first-child{border-radius:0 16px 16px 0}
.urban-base>td:last-child{border-radius:16px 0 0 16px;padding-left:14px!important}
.urban-base .wc-product-name{font-size:18px!important}
#template_header_image img{max-width:240px;height:auto}
#body_content,#body_content_inner,#body_content_inner td,#body_content_inner th,.td,.address{font-family:Rubik,Assistant,Arial,Helvetica,sans-serif!important;color:#44485a}
h1,h2,h3,.email-order-detail-heading{font-family:Rubik,Arial,Helvetica,sans-serif!important;color:#0a0a0f!important;font-weight:700!important}
#template_header h1{color:#0a0a0f!important}
.td,.address{border-color:#ece9f4!important}
.order-totals-total td,.order-totals-total th{background:#150d2b;color:#fff!important;font-weight:700;padding:14px 18px!important}
.order-totals-total th{border-radius:0 16px 16px 0}
.order-totals-total td{border-radius:16px 0 0 16px}
a{color:#7c3aed}
#template_footer td{background:#150d2b;border-radius:0 0 23px 23px}
#template_footer #credit{border:0;color:#d5cdea!important}
#template_footer #credit p{color:#d5cdea!important}';
    }

    private static function cart_link(): string
    {
        $count = 0; // computers, not parts
        foreach (WC()->cart ? WC()->cart->get_cart() : [] as $item) {
            $count += isset($item['urban']) && Urban_Rules::is_base($item['urban']['code']) ? $item['quantity'] : 0;
        }
        return sprintf('<a class="urban-cart-link" href="%s">הסל שלי%s</a>', esc_url(wc_get_cart_url()),
            $count ? sprintf(' <span aria-hidden="true">%1$d</span><span class="screen-reader-text">, מחשבים בסל: %1$d</span>', $count) : '');
    }

    public static function header(): void
    {
        ?>
<a class="skip-link screen-reader-text" href="#content">דילוג לתוכן</a>
<div class="urban-bar">
  <?php echo self::logo('a', home_url('/')); // phpcs:ignore -- escaped inside ?>
  <nav aria-label="ראשי">
    <a href="<?php echo esc_url(home_url('/')); ?>"<?php echo is_front_page() ? ' aria-current="page"' : ''; ?>>הרכבת מחשב</a>
    <a href="<?php echo esc_url(wc_get_page_permalink('myaccount')); ?>"<?php echo is_account_page() ? ' aria-current="page"' : ''; ?>><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M4 20.5c1-4 4.2-6 8-6s7 2 8 6"/></svg><span>החשבון שלי</span></a>
  </nav>
  <?php echo self::cart_link(); // phpcs:ignore -- escaped inside ?>
</div>
        <?php
    }

    public static function footer(): void
    {
        ?>
<?php echo self::logo('p'); // phpcs:ignore -- escaped inside ?>
<p>חנות הדגמה. שום תשלום כאן אינו אמיתי, ושום מחשב לא נשלח.</p>
        <?php
    }
}
