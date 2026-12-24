# オンラインアカウント API（PHP + Apache + composer）
# 登録・ログイン・同期・公開プロフィールを提供する。
# ゲームサーバー（Node.js + WebSocket、リポジトリ直下の Dockerfile）とは別サービス。

# ---- 1. composer で依存を入れる ----
FROM composer:2 AS vendor
WORKDIR /app
COPY apps/account/composer.json apps/account/composer.lock* ./
# composer.lock があればそれで固定して install する（無ければ composer.json から解決）。
# PHPMailer は 7.4.0 未満がセキュリティアドバイザリ該当のため ^7.4 を指定している
# （^6.8 では 7.0 未満しか入らず、composer の advisories block で止まる）。
# composer キャッシュは BuildKit のキャッシュマウントに残す（再取得の短縮）
RUN --mount=type=cache,target=/tmp/composer-cache \
    COMPOSER_CACHE_DIR=/tmp/composer-cache composer install --no-dev --no-interaction --no-progress --ignore-platform-req=ext-pdo_mysql

# ---- 2. 実行用（PHP + Apache、DocumentRoot は public/） ----
FROM php:8.3-apache
RUN docker-php-ext-install pdo_mysql \
    && a2enmod rewrite \
    && sed -i 's|DocumentRoot /var/www/html|DocumentRoot /var/www/html/public|' /etc/apache2/sites-available/000-default.conf \
    && sed -i 's|<Directory /var/www/>|<Directory /var/www/html/public/>|' /etc/apache2/apache2.conf \
    && printf '%s\n' '<Directory /var/www/html/public>' '    AllowOverride None' '    FallbackResource /index.php' '    Require all granted' '</Directory>' >> /etc/apache2/apache2.conf
# FallbackResource: /auth/register 等の実ファイルが無いパスを index.php へ回す
# （これが無いと Apache が 404 の HTML を返し、API が全滅する）
WORKDIR /var/www/html
COPY apps/account/ ./
COPY --from=vendor /app/vendor ./vendor
# vendor はイメージ内で作る（リポジトリには入れない）
EXPOSE 80
