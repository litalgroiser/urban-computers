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
        }, 100);
        add_filter('body_class', fn ($classes) => [...$classes, 'urban-shop']);
        add_filter('woocommerce_add_to_cart_fragments', fn ($f) => $f + ['a.urban-cart-link' => self::cart_link()]);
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
  <a class="urban-logo" href="<?php echo esc_url(home_url('/')); ?>">אורבן <span>מחשבים</span></a>
  <nav aria-label="ראשי">
    <a href="<?php echo esc_url(home_url('/')); ?>"<?php echo is_front_page() ? ' aria-current="page"' : ''; ?>>הרכבת מחשב</a>
    <a href="<?php echo esc_url(wc_get_page_permalink('myaccount')); ?>"<?php echo is_account_page() ? ' aria-current="page"' : ''; ?>>החשבון שלי</a>
  </nav>
  <?php echo self::cart_link(); // phpcs:ignore -- escaped inside ?>
</div>
        <?php
    }

    public static function footer(): void
    {
        ?>
<p class="urban-logo">אורבן <span>מחשבים</span></p>
<p>חנות הדגמה. שום תשלום כאן אינו אמיתי, ושום מחשב לא נשלח.</p>
        <?php
    }
}
