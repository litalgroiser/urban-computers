<?php
defined('ABSPATH') || exit;

/** Every part is its own cart and order line. Lines of one computer share a build_ref and change together. */
class Urban_Cart
{
    private static bool $busy = false;

    public static function init(): void
    {
        // A part can enter the cart only through the configurator
        add_filter('woocommerce_add_to_cart_validation', function () {
            wc_add_notice('את הרכיבים בוחרים בעמוד הרכבת המחשב.', 'error');
            return false;
        });
        add_action('woocommerce_before_calculate_totals', [self::class, 'sync'], 5);
        add_action('woocommerce_remove_cart_item', [self::class, 'remove_build'], 10, 2);
        add_action('woocommerce_cart_item_restored', [self::class, 'restore_build'], 10, 2);
        // Checked in the cart and again when the order is placed, in classic and block checkout
        add_action('woocommerce_check_cart_items', function () {
            foreach (self::errors(WC()->cart) as $message) {
                wc_add_notice($message, 'error');
            }
        });
        add_action('woocommerce_store_api_cart_errors', function ($errors, $cart) {
            foreach (self::errors($cart) as $message) {
                $errors->add('urban_rules', $message);
            }
        }, 10, 2);

        add_action('woocommerce_checkout_create_order_line_item', function ($line, $key, $item) {
            if (isset($item['urban'])) {
                $line->add_meta_data('build_ref', $item['urban']['ref'], true);
            }
        }, 10, 3);
        add_filter('woocommerce_order_item_display_meta_key', fn ($label, $meta) => $meta->key === 'build_ref' ? 'מחשב' : $label, 10, 2);
        add_filter('woocommerce_cart_item_quantity', fn ($html, $key, $item) => self::is_part($item) ? (string) $item['quantity'] : $html, 10, 3);
        add_filter('woocommerce_cart_item_remove_link', fn ($html, $key) => self::is_part(WC()->cart->get_cart_item($key)) ? '' : $html, 10, 2);
        remove_action('woocommerce_order_details_after_order_table', 'woocommerce_order_again_button');
    }

    private static function is_part($item): bool
    {
        return isset($item['urban']) && !Urban_Rules::is_base($item['urban']['code']);
    }

    /** Adds a computer that already passed the rules. */
    public static function add(string $base, array $parts, int $computers): void
    {
        $ref = substr(wp_generate_uuid4(), 0, 8);
        foreach ([$base => 1] + $parts as $code => $per) {
            $id = wc_get_product_id_by_sku($code);
            $key = $id ? WC()->cart->add_to_cart($id, $per * $computers, 0, [], ['urban' => ['ref' => $ref, 'code' => $code, 'per' => $per]]) : false;
            if (!$key) {
                self::remove_ref($ref);
                throw new RuntimeException("Could not add $code to the cart");
            }
        }
    }

    /** @return array<string, array<string, array>> build_ref => cart key => item */
    private static function builds($cart): array
    {
        $builds = [];
        foreach ($cart->get_cart() as $key => $item) {
            if (isset($item['urban'])) {
                $builds[$item['urban']['ref']][$key] = $item;
            }
        }
        return $builds;
    }

    private static function describe(array $items): array
    {
        $base = '';
        $computers = 0;
        $parts = [];
        foreach ($items as $item) {
            if (self::is_part($item)) {
                $parts[$item['urban']['code']] = $item['urban']['per'];
            } else {
                $base = $item['urban']['code'];
                $computers = $item['quantity'];
            }
        }
        return [$base, $parts, $computers];
    }

    /** The base line decides how many computers there are. Prices always come from the catalog. */
    public static function sync($cart): void
    {
        if (self::$busy) {
            return;
        }
        self::$busy = true;
        foreach (self::builds($cart) as $items) {
            [$base, $parts, $computers] = self::describe($items);
            $quote = Urban_Rules::quote($base, $parts);
            foreach ($items as $key => $item) {
                if ($computers && $item['quantity'] !== $item['urban']['per'] * $computers) {
                    $cart->set_quantity($key, $item['urban']['per'] * $computers, false);
                }
                if (isset($quote['lines'][$item['urban']['code']])) {
                    $cart->cart_contents[$key]['data']->set_price($quote['lines'][$item['urban']['code']]['price']);
                }
            }
        }
        self::$busy = false;
    }

    /** @return list<string> */
    public static function errors($cart): array
    {
        $messages = [];
        foreach ($cart->get_cart() as $item) {
            if (!isset($item['urban'])) {
                $messages[] = "\"{$item['data']->get_name()}\" לא חלק ממחשב. צריך להסיר אותו ולבחור בעמוד הרכבת המחשב.";
            }
        }
        foreach (self::builds($cart) as $items) {
            [$base, $parts, $computers] = self::describe($items);
            foreach (Urban_Rules::quote($base, $parts)['errors'] as $e) {
                $messages[] = $e['message'];
            }
            foreach ($items as $item) {
                if ($item['quantity'] !== $item['urban']['per'] * $computers) {
                    $messages[] = "הכמות של \"{$item['data']->get_name()}\" לא מתאימה למספר המחשבים.";
                }
            }
        }
        return array_values(array_unique($messages));
    }

    private static function remove_ref(string $ref): void
    {
        self::$busy = true;
        foreach (self::builds(WC()->cart)[$ref] ?? [] as $key => $item) {
            WC()->cart->remove_cart_item($key);
        }
        self::$busy = false;
    }

    public static function remove_build($key, $cart): void
    {
        $ref = $cart->cart_contents[$key]['urban']['ref'] ?? null;
        if (self::$busy || !$ref) {
            return;
        }
        self::$busy = true;
        foreach (self::builds($cart)[$ref] as $other => $item) {
            if ($other !== $key) {
                $cart->remove_cart_item($other);
            }
        }
        self::$busy = false;
    }

    public static function restore_build($key, $cart): void
    {
        $ref = $cart->cart_contents[$key]['urban']['ref'] ?? null;
        if (self::$busy || !$ref) {
            return;
        }
        self::$busy = true;
        foreach ($cart->get_removed_cart_contents() as $other => $item) {
            if (($item['urban']['ref'] ?? null) === $ref) {
                $cart->restore_cart_item($other);
            }
        }
        self::$busy = false;
    }
}
