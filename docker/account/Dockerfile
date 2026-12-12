# オンラインアカウント API（PHP + Apache + composer）
# 本実装はまだで、準備構造（/health の疎通確認のみ）。
# ゲームサーバー（Node.js + WebSocket、リポジトリ直下の Dockerfile）とは別サービス。

# ---- 1. composer で依存を入れる ----
FROM composer:2 AS vendor
WORKDIR /app
COPY apps/account/composer.json ./
# 依存が増えたら composer.lock もコピーして install する
RUN composer install --no-dev --no-interaction --no-progress --ignore-platform-req=ext-pdo_mysql

# ---- 2. 実行用（PHP + Apache、DocumentRoot は public/） ----
FROM php:8.3-apache
RUN docker-php-ext-install pdo_mysql \
    && a2enmod rewrite \
    && sed -i 's|DocumentRoot /var/www/html|DocumentRoot /var/www/html/public|' /etc/apache2/sites-available/000-default.conf \
    && sed -i 's|<Directory /var/www/>|<Directory /var/www/html/public/>|' /etc/apache2/apache2.conf
WORKDIR /var/www/html
COPY apps/account/ ./
COPY --from=vendor /app/vendor ./vendor
# vendor はイメージ内で作る（リポジトリには入れない）
EXPOSE 80
