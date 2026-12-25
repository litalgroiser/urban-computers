<?php
defined('ABSPATH') || exit;

/** Reads rules/catalog.json. The rules and prices exist only there. */
class Urban_Rules
{
    private static ?array $catalog = null;

    public static function catalog(): array
    {
        return self::$catalog ??= json_decode(file_get_contents(dirname(untrailingslashit(ABSPATH)) . '/rules/catalog.json'), true, 32, JSON_THROW_ON_ERROR);
    }

    public static function item(string $code): ?array
    {
        $c = self::catalog();
        return $c['bases'][$code] ?? $c['components'][$code] ?? null;
    }

    public static function is_base(string $code): bool
    {
        return isset(self::catalog()['bases'][$code]);
    }

    /** Why a part can never go with this base, or null. */
    public static function blocked(string $base, string $code): ?array
    {
        $part = self::item($code);
        if (isset($part['onlyBase']) && $part['onlyBase'] !== $base) {
            return ['code' => 'GAMING_ONLY', 'component' => $code, 'message' => "{$part['name']}: אפשרי רק ב" . self::item($part['onlyBase'])['name'] . '.'];
        }
        if (in_array($code, self::item($base)['includedCodes'], true)) {
            return ['code' => 'ALREADY_INCLUDED', 'component' => $code, 'message' => "{$part['name']}: כבר כלול ב" . self::item($base)['name'] . '.'];
        }
        return null;
    }

    /**
     * @param array<string,int> $parts quantity of each part in ONE computer
     * @return array{errors: list<array>, lines: array<string,array{qty:int,price:float}>, total: float}
     */
    public static function quote(string $base, array $parts): array
    {
        $catalog = self::catalog();
        if (!isset($catalog['bases'][$base])) {
            return ['errors' => [['code' => 'BASE_COUNT', 'message' => 'צריך לבחור דגם בסיס אחד.']], 'lines' => [], 'total' => 0.0];
        }
        $b = $catalog['bases'][$base];
        $errors = [];
        $lines = [$base => ['qty' => 1, 'price' => (float) $b['price']]];
        $hardware = (float) $b['price'];
        $ram = $b['ramGb'];

        foreach ($parts as $code => $qty) {
            $part = $catalog['components'][$code] ?? null;
            if (!$part || $qty < 1) {
                $errors[] = ['code' => 'UNKNOWN_COMPONENT', 'component' => (string) $code, 'message' => 'נבחר רכיב לא מוכר או כמות לא תקינה.'];
                continue;
            }
            if ($blocked = self::blocked($base, $code)) {
                $errors[] = $blocked;
            }
            if (isset($part['maxPerBuild']) && $qty > $part['maxPerBuild']) {
                $errors[] = ['code' => 'QTY_MISMATCH', 'component' => $code, 'message' => "{$part['name']}: אפשר לבחור עד {$part['maxPerBuild']} במחשב."];
            }
            foreach ($part['requires'] ?? [] as $need) {
                if (!isset($parts[$need]) && !in_array($need, $b['includedCodes'], true)) {
                    $n = $catalog['components'][$need];
                    $errors[] = ['code' => $code === 'INSTALL' ? 'INSTALL_NEEDS_WINDOWS' : 'GPU_NEEDS_PSU', 'component' => $code, 'fix' => $need,
                        'message' => "{$part['name']} דורש {$n['name']}. להוסיף ב־" . number_format($n['price']) . ' ₪?'];
                }
            }
            $ram += ($part['ramGb'] ?? 0) * $qty;
            if (isset($part['price'])) {
                $lines[$code] = ['qty' => $qty, 'price' => (float) $part['price']];
                $hardware += $part['kind'] === 'hardware' ? $part['price'] * $qty : 0;
            }
        }
        if ($ram > $b['maxRamGb']) {
            $errors[] = ['code' => 'RAM_LIMIT', 'component' => 'RAM-16', 'message' => "הזיכרון יגיע ל־{$ram}GB, והמקסימום בדגם הזה הוא {$b['maxRamGb']}GB."];
        }
        // Percentage items are priced last, from the base and the physical parts
        foreach ($parts as $code => $qty) {
            if (isset($catalog['components'][$code]['percentOfHardware']) && $qty >= 1) {
                $lines[$code] = ['qty' => $qty, 'price' => round($hardware * $catalog['components'][$code]['percentOfHardware'] / 100, 2)];
            }
        }
        $total = array_sum(array_map(fn ($l) => $l['qty'] * $l['price'], $lines));
        return ['errors' => $errors, 'lines' => $lines, 'total' => round($total, 2)];
    }
}
