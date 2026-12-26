<?php
/**
 * Plugin Name: Urban local environment
 * Description: Lets WordPress reach n8n and Mailpit inside the Docker network. Local use only.
 */
defined('ABSPATH') || exit;

add_filter('http_request_host_is_external', function ($external, $host) {
    return $host === 'n8n' ? true : $external;
}, 10, 2);

add_filter('http_allowed_safe_ports', function ($ports, $host) {
    return $host === 'n8n' ? array_merge($ports, [5678]) : $ports;
}, 10, 2);

add_action('phpmailer_init', function ($mailer) {
    $mailer->isSMTP();
    $mailer->Host = 'mail';
    $mailer->Port = 1025;
    $mailer->SMTPAuth = false;
    $mailer->SMTPAutoTLS = false;
});

add_filter('wp_mail_from', fn () => 'shop@urban.example');

// By default WooCommerce turns a webhook off after several failures in a row, and it stays off after n8n is back.
// Here it stays on: 02-reconcile brings what was missed, and new orders arrive at once again.
add_filter('woocommerce_max_webhook_delivery_failures', fn () => PHP_INT_MAX);
