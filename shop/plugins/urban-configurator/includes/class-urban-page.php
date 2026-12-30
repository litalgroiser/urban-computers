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
  <header class="urban-hero">
    <div>
      <h1><span>המחשב שלכם,</span> <strong>בהרכבה <em>אישית</em></strong></h1>
      <p>בוחרים דגם ושדרוגים, ורואים מיד מה מתאים וכמה זה עולה.</p>
      <a class="button" href="#urban-build">מתחילים להרכיב</a>
    </div>
    <div class="urban-stage">
      <?php echo self::image('hero', 1200, 1000, 'מחשב פתוח ופועל: כרטיס מסך ומקל זיכרון בדרך למקום שלהם', 'fetchpriority="high"'); // phpcs:ignore -- escaped inside ?>
      <?php echo self::image('hero-dim', 1200, 1000, '', 'class="urban-dim"'); // phpcs:ignore -- escaped inside ?>
      <i class="urban-fan" style="background-image:url(<?php echo esc_url(self::url('fanA')); ?>)"></i>
      <i class="urban-fan is-front" style="background-image:url(<?php echo esc_url(self::url('fanB')); ?>)"></i>
      <button type="button" class="urban-motion" aria-pressed="false">עצירת התנועה</button>
    </div>
  </header>
  <div class="urban-main" id="urban-build">
    <fieldset><legend>דגם בסיס</legend><div class="urban-bases">
      <?php foreach ($catalog['bases'] as $code => $b) : ?>
      <label class="urban-row" data-base data-ram="<?php echo esc_attr($b['ramGb']); ?>" data-included="<?php echo esc_attr(implode(' ', $b['includedCodes'])); ?>">
        <?php echo self::image($code, 840, 700); // phpcs:ignore -- escaped inside ?>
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
        <b><?php echo esc_html(isset($c['price']) ? $price($c['price']) : "{$c['percentOfComputer']}% ממחיר המחשב"); ?></b>
        <?php echo self::image($code, 480, 384, '', 'loading="lazy"'); // phpcs:ignore -- escaped inside ?></label>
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

    /** A rendered picture from assets/3d, named after the catalog code. A code without a picture shows none. */
    public static function image(string $name, int $width, int $height, string $alt = '', string $more = ''): string
    {
        $url = self::url($name);
        return !$url ? '' : sprintf('<img src="%s" width="%d" height="%d" alt="%s" %s>', esc_url($url), $width, $height, esc_attr($alt), $more);
    }

    private static function url(string $name): string
    {
        $file = "assets/3d/{$name}.webp";
        $path = plugin_dir_path(__DIR__) . $file;
        return is_file($path) ? plugin_dir_url(__DIR__) . $file . '?v=' . filemtime($path) : '';
    }

    /** A finished picture of one computer. @param array<string, int> $parts code => quantity in the order line, the base included */
    public static function computer(array $parts): string
    {
        $catalog = Urban_Rules::catalog();
        $base = current(array_filter(array_keys($parts), [Urban_Rules::class, 'is_base']));
        if (!$base) {
            return '';
        }
        $inside = array_flip([...array_keys($parts), ...$catalog['bases'][$base]['includedCodes']]);
        $sticks = 0;
        foreach ($parts as $code => $quantity) {
            $ram = $catalog['components'][$code]['ramGb'] ?? 0;
            $sticks += $ram ? intdiv($quantity, max(1, $parts[$base])) : 0;
            $size = $ram ?: ($size ?? 16);
        }
        $sticks = min(8, $sticks + intdiv($catalog['bases'][$base]['ramGb'], $size));
        if (isset($inside['GPU-HIGH'])) {
            unset($inside['GPU-MID']);
        }
        $layers = ['PSU-750' => 'psu', 'SSD-1TB' => 'ssd1', 'SSD-2TB' => 'ssd2', 'SSD-4TB' => 'ssd4', 'GPU-MID' => 'gpu-mid', 'GPU-HIGH' => 'gpu-high', 'COOL-LIQ' => 'liquid'];
        $show = ['base', ...array_values(array_intersect_key($layers, $inside)), "ram{$sticks}" . (isset($inside['COOL-LIQ']) ? '-liquid' : '')];
        return '<div class="urban-computer" aria-hidden="true">' . implode('', array_map(fn ($name) => self::image("pc-{$name}", 720, 600), $show)) . '</div>';
    }

    /** The computer as layers: a bare one, and a see-through picture for each part. configurator.js shows what was chosen. The list below it says the same in words. */
    private static function picture(): void
    {
        $layers = ['psu', 'ssd1', 'ssd2', 'ssd4', 'gpu-mid', 'gpu-high', 'liquid'];
        for ($n = 1; $n <= 8; $n++) { // the air cooler hides a part of the memory, the liquid one does not
            array_push($layers, "ram{$n}", "ram{$n}-liquid");
        }
        echo '<div class="urban-picture" aria-hidden="true">', self::image('pc-base', 720, 600); // phpcs:ignore -- escaped inside
        foreach ($layers as $name) {
            echo self::image("pc-{$name}", 720, 600, '', 'data-layer="' . esc_attr($name) . '"'); // phpcs:ignore -- escaped inside
        }
        echo '</div>';
    }
}
