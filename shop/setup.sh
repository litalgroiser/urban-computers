#!/bin/sh
# Sets up the whole shop through WP-CLI. Safe to run again. Run with: npm run shop:setup
set -eu
wp() { command wp --quiet "$@"; }
# Downloads from wordpress.org sometimes fail for a moment
retry() { for i in 1 2 3; do "$@" && return 0; echo "retrying: $*"; sleep 5; done; return 1; }

if ! wp core is-installed 2>/dev/null; then
  printf '%s\n' "$SHOP_ADMIN_PASSWORD" | wp core install --url=http://localhost:8080 --title='אורבן מחשבים' \
    --admin_user=admin --admin_email=admin@urban.example --prompt=admin_password --skip-email >/dev/null
fi

wp plugin is-installed woocommerce || retry wp plugin install woocommerce
wp plugin is-active woocommerce || wp plugin activate woocommerce
# After activation WooCommerce sends the next command to its welcome wizard. That command then does nothing, and still reports success
wp transient delete _wc_activation_redirect || true
wp theme is-installed storefront || retry wp theme install storefront
wp theme is-active storefront || wp theme activate storefront
wp language core is-installed he_IL || retry wp language core install he_IL
wp site switch-language he_IL 2>/dev/null || true
retry wp language plugin install woocommerce he_IL || true
retry wp language theme install storefront he_IL || true
wp plugin is-active urban-configurator || wp plugin activate urban-configurator

while read -r key value; do wp option update "$key" "$value"; done <<'OPTIONS'
timezone_string Asia/Jerusalem
blog_public 0
woocommerce_email_base_color #7c3aed
woocommerce_email_background_color #f5f0ff
woocommerce_email_auto_sync_with_theme no
woocommerce_email_body_background_color #ffffff
woocommerce_email_text_color #44485a
woocommerce_email_footer_text_color #6d6980
woocommerce_email_header_image http://localhost:8080/wp-content/plugins/urban-configurator/assets/brand/logo.png
woocommerce_email_header_image_width 240
woocommerce_email_header_alignment center
woocommerce_email_footer_text אורבן מחשבים · חנות הדגמה. שום תשלום כאן אינו אמיתי, ושום מחשב לא נשלח.
default_comment_status closed
woocommerce_currency ILS
woocommerce_currency_pos right_space
woocommerce_price_num_decimals 2
woocommerce_default_country IL
woocommerce_calc_taxes no
woocommerce_enable_coupons no
woocommerce_manage_stock no
woocommerce_enable_guest_checkout yes
woocommerce_checkout_phone_field required
woocommerce_enable_shipping_calc no
woocommerce_checkout_privacy_policy_text הפרטים ישמשו לטיפול בהזמנה בלבד. זו חנות הדגמה, אז עדיף למלא פרטים מומצאים.
woocommerce_coming_soon no
woocommerce_allow_tracking no
woocommerce_show_marketplace_suggestions no
OPTIONS
wp option update woocommerce_onboarding_profile '{"skipped":true}' --format=json
wp option update woocommerce_bacs_settings '{"enabled":"yes","title":"העברה בנקאית","description":"נתחיל להרכיב אחרי שהתשלום יאושר."}' --format=json
wp option update woocommerce_cod_settings '{"enabled":"no"}' --format=json
wp option update woocommerce_urban_test_settings '{"enabled":"yes"}' --format=json
wp rewrite structure '/%postname%/'

wp urban setup
wp rewrite flush
command wp urban status
