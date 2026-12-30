<?php
defined('ABSPATH') || exit;

/** The first page of "my account": the last order, earlier orders and the address. Shows only orders of the signed-in customer. */
$customer = new WC_Customer(get_current_user_id());
$query = ['customer_id' => $customer->get_id(), 'status' => array_diff(array_keys(wc_get_order_statuses()), ['wc-checkout-draft']), 'orderby' => 'date', 'order' => 'DESC'];
$found = wc_get_orders($query + ['limit' => 4, 'paginate' => true]);
$orders = $found->orders;
$last = $orders[0] ?? null;
$address = $customer->get_shipping_address_1() ? $customer->get_shipping() : $customer->get_billing();
$badge = function (WC_Order $order) {
    [$text, $colour] = Urban_Order::status($order);
    return sprintf('<span class="urban-badge" data-colour="%s">%s</span>', esc_attr($colour), esc_html($text));
};
?>
<div class="urban-dash">
  <h2>שלום, <?php echo esc_html($customer->get_first_name() ?: $customer->get_display_name()); ?></h2>
<?php if (!$last) : ?>
  <section class="urban-last">
    <div>
      <h3>עוד אין כאן הזמנות</h3>
      <p>בוחרים דגם ושדרוגים, ורואים מיד את המחיר.</p>
      <a class="button alt" href="<?php echo esc_url(home_url('/')); ?>">מתחילים להרכיב</a>
    </div>
    <div class="urban-builds"><?php echo Urban_Page::computer(['BASE-GAMING' => 1]); // phpcs:ignore -- escaped inside ?></div>
  </section>
<?php else : ?>
  <section class="urban-last">
    <div>
      <p>ההזמנה האחרונה</p>
      <h3>הזמנה <?php echo esc_html($last->get_order_number()); ?></h3>
      <?php echo $badge($last); // phpcs:ignore -- escaped inside ?>
      <p><?php echo esc_html(wc_format_datetime($last->get_date_created())); ?> · <?php echo wp_kses_post(wc_price($last->get_total())); ?></p>
      <a class="button alt" href="<?php echo esc_url($last->get_view_order_url()); ?>">לפרטי ההזמנה</a>
    </div>
    <div class="urban-builds"><?php echo Urban_Order::computers($last, 2); // phpcs:ignore -- escaped inside ?></div>
  </section>
<?php endif; ?>
  <div class="urban-dash-row">
<?php if (count($orders) > 1) : ?>
    <section>
      <h3>הזמנות קודמות</h3>
      <ul>
<?php foreach (array_slice($orders, 1) as $order) : ?>
        <li><a href="<?php echo esc_url($order->get_view_order_url()); ?>">הזמנה <?php echo esc_html($order->get_order_number()); ?></a><?php echo $badge($order); // phpcs:ignore -- escaped inside ?><span><?php echo wp_kses_post(wc_price($order->get_total())); ?></span></li>
<?php endforeach; ?>
      </ul>
<?php if ($found->total > count($orders)) : ?>
      <a href="<?php echo esc_url(wc_get_endpoint_url('orders')); ?>">לכל <?php echo (int) $found->total; ?> ההזמנות</a>
<?php endif; ?>
    </section>
<?php endif; ?>
    <section>
      <h3>הכתובת למשלוח</h3>
<?php if ($address['address_1'] ?? '') : ?>
      <p><?php echo esc_html(trim($address['first_name'] . ' ' . $address['last_name'])); ?><br><?php echo esc_html($address['address_1']); ?><br><?php echo esc_html(trim($address['city'] . ' ' . $address['postcode'])); ?></p>
<?php else : ?>
      <p>עוד לא נשמרה כתובת.</p>
<?php endif; ?>
      <a href="<?php echo esc_url(wc_get_endpoint_url('edit-address')); ?>">לעדכון הכתובת</a>
    </section>
  </div>
<?php do_action('woocommerce_account_dashboard'); ?>
</div>
