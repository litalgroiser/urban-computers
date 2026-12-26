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
        // Only how the list is split on the page. Names, prices and kinds come from the catalog.
        $groups = ['רכיבים' => [], 'שירותים ורישיון' => []];
        foreach ($catalog['components'] as $code => $c) {
            $groups[$c['kind'] === 'hardware' ? 'רכיבים' : 'שירותים ורישיון'][$code] = $c;
        }
        ob_start();
        wc_print_notices();
        ?>
<form class="urban" method="post" data-quote="<?php echo esc_url(WC_AJAX::get_endpoint('urban_quote')); ?>">
  <?php wp_nonce_field('urban_add', 'urban_nonce'); ?>
  <div class="urban-main">
    <header class="urban-hero">
      <h1><span>המחשב שלכם,</span> <strong>בהרכבה <em>אישית</em></strong></h1>
      <p>בוחרים דגם ושדרוגים, ורואים מיד מה מתאים וכמה זה עולה.</p>
    </header>
    <fieldset><legend>דגם בסיס</legend><div class="urban-bases">
      <?php foreach ($catalog['bases'] as $code => $b) : ?>
      <label class="urban-row" data-base data-ram="<?php echo esc_attr($b['ramGb']); ?>" data-included="<?php echo esc_attr(implode(' ', $b['includedCodes'])); ?>">
        <input type="radio" name="base" value="<?php echo esc_attr($code); ?>" <?php checked($base, $code); ?>>
        <span><strong><?php echo esc_html($b['name']); ?></strong><small><?php echo esc_html(implode(', ', ["זיכרון {$b['ramGb']}GB", ...$b['includes']])); ?></small></span>
        <b><?php echo esc_html($price($b['price'])); ?></b></label>
      <?php endforeach; ?>
    </div></fieldset>
    <?php foreach ($groups as $title => $components) : ?>
    <fieldset><legend><?php echo esc_html($title); ?></legend><div class="urban-options">
      <?php foreach ($components as $code => $c) : $name = 'parts[' . $code . ']'; ?>
      <label class="urban-row" data-code="<?php echo esc_attr($code); ?>"<?php echo isset($c['ramGb']) ? ' data-ram="' . esc_attr($c['ramGb']) . '"' : ''; ?>>
        <?php if (($c['maxPerBuild'] ?? null) === 1) : ?>
        <input type="checkbox" name="<?php echo esc_attr($name); ?>" value="1" <?php checked(isset($parts[$code])); ?>>
        <?php else : $max = max(array_map(fn ($b) => intdiv($b['maxRamGb'] - $b['ramGb'], $c['ramGb']), $catalog['bases'])); ?>
        <select name="<?php echo esc_attr($name); ?>"><?php for ($i = 0; $i <= $max; $i++) : ?><option value="<?php echo $i; ?>" <?php selected($parts[$code] ?? 0, $i); ?>><?php echo $i; ?></option><?php endfor; ?></select>
        <?php endif; ?>
        <span><strong><?php echo esc_html($c['name']); ?></strong><small class="urban-why" aria-live="polite"></small></span>
        <b><?php echo esc_html(isset($c['price']) ? $price($c['price']) : "{$c['percentOfHardware']}% ממחיר המחשב"); ?></b></label>
      <?php endforeach; ?>
    </div></fieldset>
    <?php endforeach; ?>
  </div>
  <aside class="urban-summary" id="urban-summary" aria-label="המחשב שלכם">
    <?php self::picture(); ?>
    <ul class="urban-lines"></ul>
    <label class="urban-count">כמה מחשבים כאלה? <input type="number" name="computers" min="1" max="100" value="<?php echo esc_attr(max(1, $computers)); ?>"></label>
    <div class="urban-errors" role="alert"></div>
    <p class="urban-total" aria-live="polite"></p>
    <button type="submit" name="urban_add" value="1" class="button alt">הוספה לסל</button>
  </aside>
  <div class="urban-mobile" hidden><strong></strong><a href="#urban-summary">לסיכום ולהוספה</a></div>
</form>
        <?php
        return ob_get_clean();
    }

    /** The computer as a drawing. configurator.js lights up what was chosen. The list below it says the same in words. */
    private static function picture(): void
    {
        ?>
<svg class="urban-picture" viewBox="0 0 320 250" aria-hidden="true" focusable="false">
  <rect class="case" x="6" y="6" width="308" height="232" rx="20"/>
  <path class="case" d="M50 238v7M270 238v7"/>
  <rect class="board" x="24" y="24" width="196" height="138" rx="10"/>
  <g class="part cooler on"><circle cx="66" cy="72" r="30"/><circle cx="66" cy="72" r="9"/><path d="M66 42v21M66 81v21M36 72h21M75 72h21"/></g>
  <g class="part tubes"><path d="M82 48C120 10 190 10 244 40M88 60C126 28 190 26 244 60"/><rect x="244" y="26" width="50" height="112" rx="8"/><circle cx="269" cy="54" r="17"/><circle cx="269" cy="109" r="17"/></g>
  <g class="ram"><?php for ($i = 0; $i < 8; $i++) : ?><rect class="part" x="<?php echo 130 + $i * 10; ?>" y="42" width="6" height="58" rx="2"/><?php endfor; ?></g>
  <g class="part gpu"><rect x="36" y="118" width="150" height="34" rx="7"/><circle cx="70" cy="135" r="11"/><circle cx="111" cy="135" r="11"/><circle class="extra" cx="152" cy="135" r="11"/></g>
  <g class="part psu"><rect x="24" y="178" width="104" height="44" rx="8"/><circle cx="50" cy="200" r="14"/><path d="M78 192h36M78 200h36M78 208h24"/></g>
  <g class="disks"><rect class="part on" x="146" y="178" width="32" height="44" rx="6"/><?php foreach (['SSD-1TB', 'SSD-2TB', 'SSD-4TB'] as $i => $code) : ?><rect class="part" data-part="<?php echo $code; ?>" x="<?php echo 186 + $i * 38; ?>" y="178" width="32" height="44" rx="6"/><?php endforeach; ?></g>
</svg>
        <?php
    }
}
