<?php
defined('ABSPATH') || exit;

/** The page where a customer builds a computer. The browser asks the server for every price and rule. */
class Urban_Page
{
    public static function init(): void
    {
        add_shortcode('urban_configurator', [self::class, 'render']);
        add_action('wc_ajax_urban_quote', [self::class, 'ajax_quote']);
        add_action('template_redirect', [self::class, 'submit']);
        add_action('wp_enqueue_scripts', function () {
            if (is_singular() && has_shortcode(get_post()->post_content, 'urban_configurator')) {
                $dir = plugin_dir_path(__DIR__);
                $url = plugin_dir_url(__DIR__);
                wp_enqueue_style('urban-configurator', $url . 'assets/configurator.css', [], filemtime($dir . 'assets/configurator.css'));
                wp_enqueue_script('urban-configurator', $url . 'assets/configurator.js', [], filemtime($dir . 'assets/configurator.js'), ['strategy' => 'defer']);
            }
        });
    }

    /** @return array{0:string,1:array<string,int>,2:int} */
    private static function selection(): array
    {
        $in = wp_unslash($_POST);
        $base = is_string($in['base'] ?? null) ? sanitize_text_field($in['base']) : '';
        $parts = [];
        foreach (is_array($in['parts'] ?? null) ? $in['parts'] : [] as $code => $qty) {
            if (is_scalar($qty) && $qty !== '' && $qty !== '0') {
                $parts[sanitize_text_field((string) $code)] = ctype_digit((string) $qty) ? (int) $qty : 0; // 0 is reported as invalid
            }
        }
        $computers = is_scalar($in['computers'] ?? 1) ? (int) ($in['computers'] ?? 1) : 0;
        return [$base, $parts, $computers];
    }

    private static function check(string $base, array $parts, int $computers): array
    {
        $quote = Urban_Rules::quote($base, $parts);
        if ($computers < 1 || $computers > 100) {
            $quote['errors'][] = ['code' => 'QTY_MISMATCH', 'message' => 'אפשר להזמין בין מחשב אחד ל־100.'];
        }
        return $quote;
    }

    public static function ajax_quote(): void
    {
        [$base, $parts, $computers] = self::selection();
        $quote = self::check($base, $parts, $computers);
        $blocked = [];
        if (Urban_Rules::is_base($base)) {
            foreach (array_keys(Urban_Rules::catalog()['components']) as $code) {
                if ($b = Urban_Rules::blocked($base, $code)) {
                    $blocked[$code] = $b['message'];
                }
            }
        }
        wp_send_json(['errors' => $quote['errors'], 'blocked' => (object) $blocked, 'lines' => $quote['lines'],
            'each' => $quote['total'], 'total' => round($quote['total'] * max($computers, 0), 2)]);
    }

    public static function submit(): void
    {
        if (!isset($_POST['urban_add'])) {
            return;
        }
        if (!wp_verify_nonce(sanitize_text_field(wp_unslash($_POST['urban_nonce'] ?? '')), 'urban_add')) {
            wc_add_notice('העמוד פתוח כבר זמן רב. צריך לרענן ולנסות שוב.', 'error');
            return;
        }
        [$base, $parts, $computers] = self::selection();
        $errors = self::check($base, $parts, $computers)['errors'];
        if ($errors) {
            foreach ($errors as $e) {
                wc_add_notice($e['message'], 'error');
            }
            return; // the page is shown again with the same selection
        }
        Urban_Cart::add($base, $parts, $computers);
        wc_add_notice('המחשב נוסף לסל.');
        wp_safe_redirect(wc_get_cart_url());
        exit;
    }

    public static function render(): string
    {
        [$base, $parts, $computers] = self::selection();
        $catalog = Urban_Rules::catalog();
        $base = Urban_Rules::is_base($base) ? $base : array_key_first($catalog['bases']);
        $price = fn ($n) => number_format($n) . ' ₪';
        ob_start();
        wc_print_notices();
        ?>
<form class="urban" method="post" data-quote="<?php echo esc_url(WC_AJAX::get_endpoint('urban_quote')); ?>">
  <?php wp_nonce_field('urban_add', 'urban_nonce'); ?>
  <fieldset><legend>דגם בסיס</legend>
    <?php foreach ($catalog['bases'] as $code => $b) : ?>
    <label class="urban-row"><input type="radio" name="base" value="<?php echo esc_attr($code); ?>" <?php checked($base, $code); ?>>
      <span><strong><?php echo esc_html($b['name']); ?></strong><small><?php echo esc_html(implode(', ', ["זיכרון {$b['ramGb']}GB", ...$b['includes']])); ?></small></span>
      <b><?php echo esc_html($price($b['price'])); ?></b></label>
    <?php endforeach; ?>
  </fieldset>
  <fieldset><legend>שדרוגים ושירותים</legend>
    <?php foreach ($catalog['components'] as $code => $c) : $name = 'parts[' . $code . ']'; ?>
    <label class="urban-row" data-code="<?php echo esc_attr($code); ?>">
      <?php if (($c['maxPerBuild'] ?? null) === 1) : ?>
      <input type="checkbox" name="<?php echo esc_attr($name); ?>" value="1" <?php checked(isset($parts[$code])); ?>>
      <?php else : $max = max(array_map(fn ($b) => intdiv($b['maxRamGb'] - $b['ramGb'], $c['ramGb']), $catalog['bases'])); ?>
      <select name="<?php echo esc_attr($name); ?>"><?php for ($i = 0; $i <= $max; $i++) : ?><option value="<?php echo $i; ?>" <?php selected($parts[$code] ?? 0, $i); ?>><?php echo $i; ?></option><?php endfor; ?></select>
      <?php endif; ?>
      <span><strong><?php echo esc_html($c['name']); ?></strong><small class="urban-why" aria-live="polite"></small></span>
      <b><?php echo esc_html(isset($c['price']) ? $price($c['price']) : "{$c['percentOfHardware']}% ממחיר המחשב"); ?></b></label>
    <?php endforeach; ?>
  </fieldset>
  <label class="urban-count">כמה מחשבים כאלה? <input type="number" name="computers" min="1" max="100" value="<?php echo esc_attr(max(1, $computers)); ?>"></label>
  <div class="urban-errors" role="alert"></div>
  <p class="urban-total" aria-live="polite"></p>
  <button type="submit" name="urban_add" value="1" class="button alt">הוספה לסל</button>
</form>
        <?php
        return ob_get_clean();
    }
}
