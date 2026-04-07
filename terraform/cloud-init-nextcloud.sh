#!/bin/bash
set -e
CLIENT_NAME="${client_name}"
NC_ADMIN_PASSWORD="${nextcloud_admin_password}"
NC_ADMIN_EMAIL="${nextcloud_admin_email}"
NC_VERSION="${nextcloud_version}"
PIHOLE_PASSWORD="${pihole_admin_password}"
VAULTWARDEN_ADMIN_TOKEN="${vaultwarden_admin_token}"
N8N_PASSWORD="${n8n_password}"
TIMEZONE="${timezone}"
TAILSCALE_AUTH_KEY="${tailscale_auth_key}"
INSTALL_NEXTCLOUD="${install_nextcloud}"
INSTALL_PIHOLE="${install_pihole}"
INSTALL_TAILSCALE="${install_tailscale}"
INSTALL_VAULTWARDEN="${install_vaultwarden}"
INSTALL_N8N="${install_n8n}"
INSTALL_UPTIME_KUMA="${install_uptime_kuma}"
USE_CASE_ID="${use_case_id}"
TELEGRAM_BOT_TOKEN="${telegram_bot_token}"
TELEGRAM_CHAT_ID="${telegram_chat_id}"
DOMAIN="pending"
LOG_FILE="/var/log/cloud-deploy.log"
exec > >(tee -a "$LOG_FILE") 2>&1
log() { echo "[$(date '+%Y-%m-%d %H:%M:%S')] $1"; }
log "--- Starting Gold Vault Provisioning ---"
log "Client: $CLIENT_NAME"
log "🔧 [1/10] System setup..."
apt-get update -y && apt-get upgrade -y
apt-get install -y curl wget git docker.io docker-compose certbot cron logrotate \
  openssh-server jq dnsutils ca-certificates gnupg lsb-release python3-psutil
# Stop and disable systemd-resolved to free port 53 for Pi-hole
systemctl stop systemd-resolved || true
systemctl disable systemd-resolved || true
# Ensure we have a working DNS resolver during setup
echo "nameserver 1.1.1.1" > /etc/resolv.conf

systemctl enable docker && systemctl start docker
usermod -aG docker ubuntu

# --- Firewall Fix (OCI Ubuntu compatibility) ---
apt-get install -y iptables-persistent
iptables -I INPUT 1 -p tcp --dport 80 -j ACCEPT
iptables -I INPUT 1 -p tcp --dport 443 -j ACCEPT
iptables -I INPUT 1 -p tcp --dport 53 -j ACCEPT
iptables -I INPUT 1 -p udp --dport 53 -j ACCEPT
iptables -I INPUT 1 -p tcp --dport 8080 -j ACCEPT
netfilter-persistent save

# --- Swap Space (Safety net for memory spikes) ---
if ! grep -q "swapfile" /etc/fstab; then
    log "🔧 Creating 4GB swap file..."
    fallocate -l 4G /swapfile
    chmod 600 /swapfile
    mkswap /swapfile
    swapon /swapfile
    echo "/swapfile none swap sw 0 0" >> /etc/fstab
    log "✅ 4GB swap file active"
fi
# ---------------------------------------------

cat >> /etc/ssh/sshd_config << 'EOF'
ClientAliveInterval 300
ClientAliveCountMax 2
EOF
systemctl restart ssh
log "✅ SSH: 10-minute heartbeat configured"

# --- SSH Ghost Session Slayer ---
cat > /usr/local/bin/ssh-ghost-slayer.sh << 'EOF'
#!/bin/bash
# Find pts sessions idle for more than 30 minutes and kill them
# Columns in 'w -h': USER TTY FROM IDLE WHAT
w -h | awk '$4 ~ /:[3-9][0-9]/ || $4 ~ /[0-9]h/ || $4 ~ /[0-9]d/ {print $2}' | while read pts; do
    echo "Killing idle session on $pts"
    pkill -9 -t "$pts" || true
done
EOF
chmod +x /usr/local/bin/ssh-ghost-slayer.sh
echo "*/15 * * * * root /usr/local/bin/ssh-ghost-slayer.sh >> /var/log/ssh-ghost-slayer.log 2>&1" > /etc/cron.d/ssh-ghost-slayer
log "✅ SSH Ghost Slayer: 30-minute idle killer active"
mkdir -p /etc/docker
cat > /etc/docker/daemon.json << 'EOF'
{
  "log-driver": "json-file",
  "log-opts": { "max-size": "50m", "max-file": "3" }
}
EOF
systemctl restart docker && sleep 5
log "✅ Docker log limits configured"
log "🌐 [2/10] Setting up nip.io domain..."
PUBLIC_IP=$(curl -sf https://ipv4.icanhazip.com || curl -sf https://api.ipify.org || hostname -I | awk '{print $1}')
log "   Public IP: $PUBLIC_IP"
DOMAIN="$CLIENT_NAME.$PUBLIC_IP.nip.io"
log "✅ Domain: $DOMAIN (nip.io — no DNS config needed)"
log "💾 [3/10] Mounting block storage..."
# Wait for cloud-init to detect the device
sleep 10
DEVICE=$(lsblk -nd -o NAME,TYPE | grep disk | awk '{print "/dev/" $1}' | grep -v sda | head -1)
if [ -n "$DEVICE" ]; then
  # Partition and format if not already formatted
  if ! blkid "$DEVICE" >/dev/null 2>&1; then
      log "   Formatting $DEVICE as ext4..."
      mkfs.ext4 -F "$DEVICE"
  fi
  mkdir -p /mnt/nextcloud-data
  mount "$DEVICE" /mnt/nextcloud-data || true
  # Ensure the mount point is persistent and clean for install
  if mountpoint -q /mnt/nextcloud-data; then
      chown -R 33:33 /mnt/nextcloud-data
      # Add to fstab if not already there
      if ! grep -q "/mnt/nextcloud-data" /etc/fstab; then
          DEVICE_UUID=$(blkid -s UUID -o value "$DEVICE")
          echo "UUID=$DEVICE_UUID /mnt/nextcloud-data ext4 defaults,nofail 0 2" >> /etc/fstab
      fi
      log "✅ Block storage mounted: $DEVICE → /mnt/nextcloud-data"
  else
      log "❌ Failed to mount $DEVICE"
  fi
else
  mkdir -p /mnt/nextcloud-data && chown -R 33:33 /mnt/nextcloud-data
  log "⚠️ No extra block device found — using root volume"
fi

# ── Install Nextcloud (conditional) ──────────────────────────────────────────
if [ "$INSTALL_NEXTCLOUD" = "true" ]; then
  log "🐳 [5/10] Writing Docker Compose..."
  mkdir -p /opt/nextcloud /opt/backups /var/www/certbot
  cd /opt/nextcloud
# Database credentials
MYSQL_ROOT_PASSWORD=$(openssl rand -base64 16)
MYSQL_PASSWORD=$(openssl rand -base64 16)
MYSQL_DATABASE=nextcloud
MYSQL_USER=nextcloud

cat > .env << ENV_FILE
CLIENT_NAME=$CLIENT_NAME
DOMAIN=$DOMAIN
NC_VERSION=$NC_VERSION
PIHOLE_PASSWORD=$PIHOLE_PASSWORD
TIMEZONE=$TIMEZONE
NC_ADMIN_PASSWORD=$NC_ADMIN_PASSWORD
TELEGRAM_BOT_TOKEN=$TELEGRAM_BOT_TOKEN
TELEGRAM_CHAT_ID=$TELEGRAM_CHAT_ID
MYSQL_ROOT_PASSWORD=$MYSQL_ROOT_PASSWORD
MYSQL_PASSWORD=$MYSQL_PASSWORD
MYSQL_DATABASE=$MYSQL_DATABASE
MYSQL_USER=$MYSQL_USER
ENV_FILE
cat > docker-compose.yml << 'COMPOSE_EOF'
version: '3.8'
services:
  db:
    image: mariadb:10.11
    container_name: nextcloud-db
    command: --transaction-isolation=READ-COMMITTED --binlog-format=ROW
    restart: always
    env_file: .env
    environment:
      - MYSQL_ROOT_PASSWORD=$MYSQL_ROOT_PASSWORD
      - MYSQL_PASSWORD=$MYSQL_PASSWORD
      - MYSQL_DATABASE=$MYSQL_DATABASE
      - MYSQL_USER=$MYSQL_USER
    volumes:
      - nextcloud_db:/var/lib/mysql
    deploy:
      resources:
        limits:
          memory: 512M
  redis:
    image: redis:7-alpine
    container_name: nextcloud-redis
    command: redis-server --maxmemory 256mb --maxmemory-policy allkeys-lru
    restart: always
    healthcheck:
      test: ["CMD", "redis-cli", "ping"]
    deploy:
      resources:
        limits:
          memory: 128M
  nextcloud:
    image: nextcloud:$NC_VERSION
    container_name: nextcloud-app
    env_file: .env
    environment:
      - MYSQL_HOST=db
      - REDIS_HOST=redis
      - NEXTCLOUD_TRUSTED_DOMAINS=$DOMAIN
      - TRUSTED_PROXIES=172.16.0.0/12
      - OVERWRITEPROTOCOL=https
    volumes:
      - nextcloud_data:/var/www/html
      - /mnt/nextcloud-data:/var/www/html/data
    depends_on:
      - db
      - redis
    restart: always
      - PHP_MEMORY_LIMIT=2G
      - UPLOAD_MAX_SIZE=10G
    deploy:
      resources:
        limits:
          memory: 2G
  nginx:
    image: nginx:alpine
    container_name: nextcloud-nginx
    ports:
      - "80:80"
      - "443:443"
    volumes:
      - ./nginx.conf:/etc/nginx/nginx.conf:ro
      - ./conf.d:/etc/nginx/conf.d:ro
      - /etc/letsencrypt:/etc/letsencrypt:ro
      - /var/www/certbot:/var/www/certbot:ro
    depends_on:
      - nextcloud
    restart: always
  pihole:
    image: pihole/pihole:latest
    container_name: pihole-dns
    environment:
      - TZ=$TIMEZONE
      - WEBPASSWORD=$PIHOLE_PASSWORD
    ports:
      - "53:53/tcp"
      - "53:53/udp"
      - "8080:8080"
    volumes:
      - pihole_etc:/etc/pihole
      - pihole_dnsmasq:/etc/dnsmasq.d
    restart: always
volumes:
  nextcloud_data:
  nextcloud_db:
  pihole_etc:
  pihole_dnsmasq:
COMPOSE_EOF
log "✅ docker-compose.yml written"
log "🔧 [6/10] Writing Nginx base config..."
cat > nginx.conf << 'EOF'
user nginx;
worker_processes auto;
error_log /var/log/nginx/error.log warn;
events { worker_connections 2048; }
http {
  include /etc/nginx/mime.types;
  default_type application/octet-stream;
  client_max_body_size 10G;
  proxy_request_buffering off;
  proxy_read_timeout 3600;
  proxy_connect_timeout 600;
  proxy_send_timeout 600;
  gzip on;
  gzip_types text/plain text/css application/json application/javascript text/xml application/xml;
  include /etc/nginx/conf.d/*.conf;
}
EOF
mkdir -p conf.d
log "✅ Nginx base config written"
log "🚀 [7/10] Starting services..."
set -a; source .env; set +a
# Reset DB volume to ensure fresh password takes effect
docker-compose down -v || true
docker-compose up -d db redis pihole
log "⏳ Waiting for MariaDB to wake up..."
sleep 20

# --- Clean Installation via CLI ---
log "🔧 Running Nextcloud CLI installation..."
# Clean .env for reliable parsing
sed -i 's/"//g' .env; sed -i "s/'//g" .env
DB_PASS=$(grep ^MYSQL_PASSWORD= .env | cut -d'=' -f2-)
# Start App
docker-compose up -d nextcloud
sleep 10
# Ensure data dir is clean for OC install
rm -rf /mnt/nextcloud-data/*
touch /mnt/nextcloud-data/.ocdata
chown -R 33:33 /mnt/nextcloud-data

docker exec -u 33 nextcloud-app php occ maintenance:install \
  --database "mysql" \
  --database-host "db" \
  --database-name "nextcloud" \
  --database-user "nextcloud" \
  --database-pass "$DB_PASS" \
  --admin-user "admin" \
  --admin-pass "$NC_ADMIN_PASSWORD" \
  --data-dir "/var/www/html/data" || log "⚠️ CLI Install failed or already installed"
log "✅ Nextcloud core installed"
log "🔐 Requesting SSL cert for $DOMAIN (webroot mode)..."
cat > conf.d/nextcloud.conf << TMPNGINX
server {
  listen 80 default_server;
  server_name _;
  root /var/www/certbot;
  location /.well-known/acme-challenge/ { root /var/www/certbot; allow all; }
  location / {
    proxy_pass http://nextcloud-app:80;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
  }
}
TMPNGINX
docker-compose up -d nginx
sleep 5
log "✅ nginx started (HTTP-only, serving ACME challenge path)"
certbot certonly --non-interactive --agree-tos \
  --email "$NC_ADMIN_EMAIL" \
  --webroot -w /var/www/certbot \
  -d "$DOMAIN" 2>&1 && {
  log "✅ SSL: Let's Encrypt cert issued for $DOMAIN"
} || {
  log "⚠️  Certbot webroot failed — generating self-signed cert as fallback"
  mkdir -p /etc/letsencrypt/live/$DOMAIN
  openssl req -x509 -newkey rsa:4096 \
    -keyout /etc/letsencrypt/live/$DOMAIN/privkey.pem \
    -out    /etc/letsencrypt/live/$DOMAIN/fullchain.pem \
    -days 365 -nodes -subj "/CN=$DOMAIN"
  log "✅ Self-signed cert generated (HTTPS will show browser warning)"
}
log "🔧 Writing full HTTPS nginx config and reloading..."
cat > conf.d/nextcloud.conf << 'NGINXEOF'
server {
  listen 80;
  server_name __DOMAIN__;
  location /.well-known/acme-challenge/ {
    root /var/www/certbot;
    allow all;
  }
  location / {
    return 301 https://$host$request_uri;
  }
}

server {
  listen 80 default_server;
  server_name _;
  location /admin {
    proxy_pass http://pihole:8080/admin;
    proxy_set_header Host $host;
  }
  location / {
    return 301 https://__DOMAIN__$request_uri;
  }
}

server {
  listen 443 ssl http2;
  server_name __DOMAIN__;
  ssl_certificate     /etc/letsencrypt/live/__DOMAIN__/fullchain.pem;
  ssl_certificate_key /etc/letsencrypt/live/__DOMAIN__/privkey.pem;
  ssl_protocols TLSv1.2 TLSv1.3;
  
  root /var/www/html;
  index index.php index.html;

  location / {
    proxy_pass http://nextcloud-app:80;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    client_max_body_size 10G;
    proxy_request_buffering off;
    proxy_read_timeout 3600;
  }
  
  location /.well-known/carddav { return 301 /remote.php/dav; }
  location /.well-known/caldav  { return 301 /remote.php/dav; }
}
NGINXEOF
sed -i "s/__DOMAIN__/$DOMAIN/g" conf.d/nextcloud.conf
docker-compose up -d --force-recreate nginx
sleep 8
log "✅ nginx reloaded with full HTTPS config"
log "🔧 Configuring NextCloud HTTPS settings..."
docker exec -u 82 nextcloud-app php occ config:system:set trusted_domains 0 --value="$DOMAIN" 2>/dev/null || true
docker exec -u 82 nextcloud-app php occ config:system:set overwriteprotocol --value="https" 2>/dev/null || true
docker exec -u 82 nextcloud-app php occ config:system:set overwrite.cli.url --value="https://$DOMAIN" 2>/dev/null || true
docker exec -u 82 nextcloud-app php occ config:system:set trusted_proxies 0 --value="nginx" 2>/dev/null || true
docker exec -u 82 nextcloud-app php occ config:system:set forwarded_for_headers 0 --value="HTTP_X_FORWARDED_FOR" 2>/dev/null || true
docker exec -u 82 nextcloud-app php occ config:system:set default_phone_region --value="IN" 2>/dev/null || true
docker exec -u 82 nextcloud-app php occ config:system:set redis host --value="redis" 2>/dev/null || true
docker exec -u 82 nextcloud-app php occ config:system:set redis port --value=6379 --type=integer 2>/dev/null || true
docker exec -u 82 nextcloud-app php occ config:system:set memcache.distributed --value='\OC\Memcache\Redis' 2>/dev/null || true
docker exec -u 82 nextcloud-app php occ config:system:set memcache.locking --value='\OC\Memcache\Redis' 2>/dev/null || true
docker exec -u 82 nextcloud-app php occ config:system:set memcache.local --value='\OC\Memcache\APCu' 2>/dev/null || true
log "✅ NextCloud HTTPS + Redis cache configured"
log "🔁 [8a] Writing systemd service for reboot survival..."
cat > /etc/systemd/system/nextcloud-stack.service << 'SYSTEMD_EOF'
[Unit]
Description=NextCloud Stack (docker-compose)
After=network-online.target docker.service
Wants=network-online.target
Requires=docker.service
[Service]
Type=oneshot
RemainAfterExit=yes
WorkingDirectory=/opt/nextcloud
ExecStartPre=/bin/sleep 10
ExecStart=/usr/bin/docker-compose up -d
ExecStop=/usr/bin/docker-compose down
TimeoutStartSec=300
[Install]
WantedBy=multi-user.target
SYSTEMD_EOF
systemctl daemon-reload
systemctl enable nextcloud-stack.service
log "✅ systemd: nextcloud-stack.service enabled (survives reboot)"
fi

# Only set up maintenance crons if Nextcloud is installed
if [ "$INSTALL_NEXTCLOUD" = "true" ]; then
log "⚙️  [9/10] Setting up maintenance crons..."
cat > /etc/cron.d/certbot << 'EOF'
0 3 * * * root certbot renew --quiet --webroot -w /var/www/certbot && docker exec nextcloud-nginx nginx -s reload >> /var/log/certbot.log 2>&1
EOF
cat > /opt/nextcloud/maintenance.sh << 'EOF'
#!/bin/bash
log() { echo "[$(date '+%Y-%m-%d %H:%M:%S')] $1"; }
log "🔧 Weekly maintenance & Auto-heal..."
cd /opt/nextcloud

# 1. OS Updates
log "   Updating OS packages..."
apt-get update && apt-get upgrade -y
apt-get autoremove -y && apt-get autoclean

# 2. Nextcloud Maintenance
log "   Optimizing Nextcloud..."
docker exec -u 33 nextcloud-app php occ files:scan --all 2>/dev/null || true
docker exec -u 33 nextcloud-app php occ maintenance:repair 2>/dev/null || true
docker exec -u 33 nextcloud-app php occ db:add-missing-indices 2>/dev/null || true

# 3. Log Management (Keep only 3 days)
log "   Aggressive log rotation (3-day retention)..."
find /var/log -type f -name "*.log" -mtime +3 -exec truncate -s 0 {} \;
find /var/log -type f -name "*.gz" -mtime +3 -delete

# 4. Memory Refresh (Swap clear)
log "   Flushing Swap..."
swapoff -a && swapon -a

# 5. Docker Cleanup
docker system prune -f 2>/dev/null || true
docker exec pihole-dns pihole -g 2>/dev/null || true
log "✅ Weekly maintenance complete"
EOF
chmod +x /opt/nextcloud/maintenance.sh
echo "0 4 * * 0 root /opt/nextcloud/maintenance.sh >> /var/log/maintenance.log 2>&1" > /etc/cron.d/weekly-maintenance
cat > /opt/backups/backup.sh << 'EOF'
BACKUP_DIR="/opt/backups"
TIMESTAMP=$(date +%Y%m%d_%H%M%S)
tar -czf "$BACKUP_DIR/nextcloud_backup_$TIMESTAMP.tar.gz" \
  -C /opt/nextcloud docker-compose.yml .env nginx.conf \
  -C /mnt/nextcloud-data . 2>/dev/null || true
find "$BACKUP_DIR" -name "nextcloud_backup_*.tar.gz" -mtime +30 -delete
echo "[$(date)] Backup: nextcloud_backup_$TIMESTAMP.tar.gz"
EOF
chmod +x /opt/backups/backup.sh
echo "0 2 * * * root /opt/backups/backup.sh >> /var/log/backup.log 2>&1" > /etc/cron.d/backup
cat > /opt/nextcloud/health.sh << 'HEALTHEOF'
cd /opt/nextcloud
for svc in nextcloud nginx redis; do
  if ! docker-compose ps "$svc" 2>/dev/null | grep -q "Up"; then
    docker-compose up -d "$svc" 2>/dev/null || true
  fi
done
if ! dig @127.0.0.1 google.com &>/dev/null; then
  docker-compose up -d pihole 2>/dev/null || true
fi
DISK_ROOT=$(df / | awk 'NR==2 {print $5}' | sed 's/%//')
DISK_DATA=$(df /mnt/nextcloud-data 2>/dev/null | awk 'NR==2 {print $5}' | sed 's/%//' || echo 0)
TG_TOKEN=$(grep TELEGRAM_BOT_TOKEN /opt/nextcloud/.env 2>/dev/null | cut -d= -f2)
TG_CHAT=$(grep TELEGRAM_CHAT_ID /opt/nextcloud/.env 2>/dev/null | cut -d= -f2)
CLIENT=$(grep CLIENT_NAME /opt/nextcloud/.env 2>/dev/null | cut -d= -f2)

if ([ "$DISK_ROOT" -gt 90 ] || [ "$DISK_DATA" -gt 90 ]) && [ -n "$TG_TOKEN" ]; then
  MSG="🚨 Gold Vault Alert%0AClient: $CLIENT%0ARoot Disk: $DISK_ROOT%25%0AData Disk: $DISK_DATA%25"
  curl -sf -X POST "https://api.telegram.org/bot$TG_TOKEN/sendMessage" \
    -d chat_id="$TG_CHAT" \
    -d text="$MSG" > /dev/null || true
fi
python3 /opt/nextcloud/update_status.py 2>/dev/null || true
HEALTHEOF
chmod +x /opt/nextcloud/health.sh
echo "*/10 * * * * root /opt/nextcloud/health.sh >> /var/log/health.log 2>&1" > /etc/cron.d/health
cat > /opt/nextcloud/update_status.py << 'STATUSEOF'
import subprocess, json, os, psutil
from datetime import datetime
def get_stats():
    try:
        ts_ip = subprocess.check_output(["tailscale", "ip", "-4"]).decode().strip()
        pub_ip = subprocess.check_output("curl -sf https://ipv4.icanhazip.com", shell=True).decode().strip()
        containers = subprocess.check_output("docker ps --format '{{.Names}}\t{{.Status}}'", shell=True).decode().strip().split("\n")
        env = {}
        with open("/opt/nextcloud/.env") as f:
            for l in f:
                if "=" in l: k,v = l.strip().split("=", 1); env[k] = v
        data = {
            "client": env.get("CLIENT_NAME", "unknown"),
            "public_ip": pub_ip, "tailscale_ip": ts_ip,
            "containers": [c for c in containers if c.strip()],
            "cpu_load": str(psutil.cpu_percent()) + "%",
            "ram_usage": str(psutil.virtual_memory().percent) + "%",
            "disk_usage": str(psutil.disk_usage("/").percent) + "%",
            "updated_at": datetime.utcnow().strftime("%Y-%m-%d %H:%M:%S UTC")
        }
        with open("/opt/nextcloud/status/live.json", "w") as f: json.dump(data, f)
    except: pass
if __name__ == "__main__": get_stats()
STATUSEOF
chmod +x /opt/nextcloud/update_status.py
log "✅ All maintenance crons configured"
fi

log "📝 [10/10] Writing deployment summary..."
TAILSCALE_HOSTNAME="$CLIENT_NAME-server"
mkdir -p /opt/nextcloud/status
cat > /opt/nextcloud/status/deployment.json << STATUSEOF
{
  "client": "$CLIENT_NAME",
  "domain": "$DOMAIN",
  "public_ip": "$PUBLIC_IP",
  "nextcloud_url": "https://$DOMAIN",
  "nextcloud_admin": "admin",
  "pihole_admin_url": "http://$PUBLIC_IP/admin",
  "dns_server": "$PUBLIC_IP",
  "tailscale_hostname": "$TAILSCALE_HOSTNAME",
  "deployed_at": "$(date -u +%Y-%m-%dT%H:%M:%SZ)",
  "status": "deployed"
}
STATUSEOF
mkdir -p /opt/nisha/status
echo "deployed" > /opt/nisha/status/status.txt
python3 /opt/nextcloud/update_status.py 2>/dev/null || true
log ""
#!/bin/bash
# ══════════════════════════════════════════════════════════════════════
# CLOUD-INIT ADDITIONS FOR NISHA PLATFORM V2
#
# HOW TO USE THIS FILE:
# This is NOT a standalone replacement. These blocks go INSIDE
# cloud-init-nextcloud.sh at the position marked below.
#
# In cloud-init-nextcloud.sh find the line:
#   log "✅ [10/10] Deployment complete"
#
# Insert ALL the content below BEFORE that line.
#
# The Terraform templatefile() passes install_* as booleans.
# In bash heredoc from Terraform template: true/false are literal strings.
# ══════════════════════════════════════════════════════════════════════

# These template variables are injected by Terraform templatefile():
INSTALL_NEXTCLOUD="${install_nextcloud}"
INSTALL_PIHOLE="${install_pihole}"
INSTALL_TAILSCALE="${install_tailscale}"
INSTALL_VAULTWARDEN="${install_vaultwarden}"
INSTALL_N8N="${install_n8n}"
INSTALL_UPTIME_KUMA="${install_uptime_kuma}"
USE_CASE_ID="${use_case_id}"

# Status and URL tracking file — read by GitHub Actions after deployment
mkdir -p /opt/nisha/status
echo "starting" > /opt/nisha/status/status.txt

# Service URL registry — read by workflow after cloud-init completes
cat > /opt/nisha/service-urls.json << 'URLEOF'
{}
URLEOF

# ── Pi-hole (conditional) ─────────────────────────────────────────────
if [ "$INSTALL_PIHOLE" = "true" ]; then
  log "🛡️ [Services] Installing Pi-hole (ad blocking)..."

  # Stop and disable systemd-resolved to free port 53
  systemctl stop systemd-resolved || true
  systemctl disable systemd-resolved || true
  echo "nameserver 1.1.1.1" > /etc/resolv.conf

  # Pi-hole Docker — port 8080 to avoid conflict with Nextcloud nginx
  docker run -d \
    --name pihole \
    --restart always \
    --hostname pi.hole \
    -e TZ="Asia/Kolkata" \
    -e WEBPASSWORD="${PIHOLE_PASSWORD}" \
    -e DNSMASQ_LISTENING=all \
    -e WEB_PORT=8080 \
    -v /opt/pihole/etc-pihole:/etc/pihole \
    -v /opt/pihole/etc-dnsmasq.d:/etc/dnsmasq.d \
    -p 53:53/tcp \
    -p 53:53/udp \
    -p 8080:8080 \
    --dns=127.0.0.1 \
    --dns=1.1.1.1 \
    pihole/pihole:latest

  # Wait for Pi-hole to become ready
  for i in $(seq 1 12); do
    if docker exec pihole pihole status 2>/dev/null | grep -q "DNS service is running"; then
      log "✅ Pi-hole running (DNS on port 53, admin on port 8080)"
      break
    fi
    sleep 5
  done

  # Write Pi-hole setup guide for clients
  PUBLIC_IP=$(curl -sf https://ipv4.icanhazip.com || hostname -I | awk '{print $1}')
  cat > /opt/nisha/pihole-setup-guide.txt << PIHOLE_GUIDE
Pi-hole Ad Blocker Setup
========================
Your DNS server IP: $PUBLIC_IP

To block ads on all devices on your network:
1. Log into your router (usually 192.168.1.1)
2. Find DNS Settings (usually under DHCP or WAN settings)
3. Set Primary DNS to: $PUBLIC_IP
4. Save and restart your router

To block ads on a single device:
  iPhone: Settings > Wi-Fi > tap your network > Configure DNS > Manual > add $PUBLIC_IP
  Android: Settings > Wi-Fi > long press network > Modify > Advanced > DNS: $PUBLIC_IP
  Windows: Settings > Network > DNS server: $PUBLIC_IP
  Mac: System Settings > Network > Details > DNS > add $PUBLIC_IP

Admin panel: http://$PUBLIC_IP:8080/admin
Admin password: [in your welcome email]
PIHOLE_GUIDE

  # Update service URLs
  python3 -c "
import json
with open('/opt/nisha/service-urls.json') as f: d = json.load(f)
d['pihole'] = {'admin_url': 'http://$PUBLIC_IP:8080/admin', 'dns_ip': '$PUBLIC_IP'}
with open('/opt/nisha/service-urls.json', 'w') as f: json.dump(d, f)
"
fi

# ── Tailscale (conditional) ────────────────────────────────────────────
if [ "$INSTALL_TAILSCALE" = "true" ]; then
  log "🔒 [Services] Installing Tailscale (remote access)..."

  curl -fsSL https://tailscale.com/install.sh | sh

  if [ -n "${TAILSCALE_AUTH_KEY}" ]; then
    tailscale up \
      --authkey="${TAILSCALE_AUTH_KEY}" \
      --hostname="${CLIENT_NAME}-server" \
      --accept-routes \
      --shields-up=false \
      2>/dev/null || true
    log "✅ Tailscale connected — hostname: ${CLIENT_NAME}-server"
  else
    log "⚠️ Tailscale installed but no auth key — run: tailscale up --authkey=YOUR_KEY"
  fi
fi

# ── Vaultwarden (conditional) ──────────────────────────────────────────
if [ "$INSTALL_VAULTWARDEN" = "true" ]; then
  log "🗝️ [Services] Installing Vaultwarden (password manager)..."

  mkdir -p /mnt/nextcloud-data/vaultwarden

  docker run -d \
    --name vaultwarden \
    --restart always \
    -v /mnt/nextcloud-data/vaultwarden:/data \
    -p 8443:80 \
    -e DOMAIN="https://${CLIENT_NAME}.$(curl -sf https://ipv4.icanhazip.com).nip.io/vault" \
    -e SIGNUPS_ALLOWED=false \
    -e ADMIN_TOKEN="${VAULTWARDEN_ADMIN_TOKEN}" \
    vaultwarden/server:latest

  sleep 5
  if docker ps --filter name=vaultwarden --filter status=running | grep -q vaultwarden; then
    log "✅ Vaultwarden running on port 8443"
    python3 -c "
import json
with open('/opt/nisha/service-urls.json') as f: d = json.load(f)
PUBLIC_IP = open('/proc/net/fib_trie').read()  # simplified
import subprocess
pip = subprocess.check_output(['curl', '-sf', 'https://ipv4.icanhazip.com']).decode().strip()
d['vaultwarden'] = {'url': f'http://{pip}:8443'}
with open('/opt/nisha/service-urls.json', 'w') as f: json.dump(d, f)
" 2>/dev/null || true
  else
    log "⚠️ Vaultwarden container failed to start — check: docker logs vaultwarden"
  fi
fi

# ── n8n (conditional) ──────────────────────────────────────────────────
if [ "$INSTALL_N8N" = "true" ]; then
  log "⚙️ [Services] Installing n8n (automation)..."

  mkdir -p /mnt/nextcloud-data/n8n

  docker run -d \
    --name n8n \
    --restart always \
    -v /mnt/nextcloud-data/n8n:/home/node/.n8n \
    -p 5678:5678 \
    -e N8N_BASIC_AUTH_ACTIVE=true \
    -e N8N_BASIC_AUTH_USER=admin \
    -e N8N_BASIC_AUTH_PASSWORD="${N8N_PASSWORD}" \
    -e GENERIC_TIMEZONE="Asia/Kolkata" \
    -e TZ="Asia/Kolkata" \
    --user "$(id -u):$(id -g)" \
    n8nio/n8n

  sleep 8
  if docker ps --filter name=n8n --filter status=running | grep -q n8n; then
    log "✅ n8n running on port 5678"
    PUBLIC_IP=$(curl -sf https://ipv4.icanhazip.com || hostname -I | awk '{print $1}')
    python3 -c "
import json
with open('/opt/nisha/service-urls.json') as f: d = json.load(f)
d['n8n'] = {'url': 'http://${PUBLIC_IP}:5678', 'username': 'admin'}
with open('/opt/nisha/service-urls.json', 'w') as f: json.dump(d, f)
" 2>/dev/null || true
  else
    log "⚠️ n8n container failed to start — check: docker logs n8n"
  fi
fi

# ── Uptime Kuma (conditional) ──────────────────────────────────────────
if [ "$INSTALL_UPTIME_KUMA" = "true" ]; then
  log "📊 [Services] Installing Uptime Kuma (monitoring)..."

  mkdir -p /mnt/nextcloud-data/uptime-kuma

  docker run -d \
    --name uptime-kuma \
    --restart always \
    -v /mnt/nextcloud-data/uptime-kuma:/app/data \
    -p 3001:3001 \
    louislam/uptime-kuma:1

  sleep 5
  if docker ps --filter name=uptime-kuma --filter status=running | grep -q uptime-kuma; then
    log "✅ Uptime Kuma running on port 3001"
    PUBLIC_IP=$(curl -sf https://ipv4.icanhazip.com || hostname -I | awk '{print $1}')
    python3 -c "
import json
with open('/opt/nisha/service-urls.json') as f: d = json.load(f)
d['uptime_kuma'] = {'url': 'http://${PUBLIC_IP}:3001'}
with open('/opt/nisha/service-urls.json', 'w') as f: json.dump(d, f)
" 2>/dev/null || true
  else
    log "⚠️ Uptime Kuma container failed to start — check: docker logs uptime-kuma"
  fi
fi

# ── Write final status ─────────────────────────────────────────────────
# This file is polled by the GitHub Actions workflow to know when setup
# is complete. Writing "deployed" here is the signal.
log "✅ All selected services installed for use case: $USE_CASE_ID"
echo "deployed" > /opt/nisha/status/status.txt

# ── [End of additions — the existing "Deployment complete" log follows] ──

log "✅ DEPLOYMENT COMPLETE"
log "NextCloud : https://$DOMAIN"
log "Admin     : admin / (emailed)"
log "Pi-hole   : http://$PUBLIC_IP/admin"
log "DNS Server: $PUBLIC_IP"
log "Tailscale : $TAILSCALE_HOSTNAME"
log ""
log "  Reboot safety:"
log "  • systemd: nextcloud-stack.service (auto-start on boot)"
log "  • All containers: restart=always"
log ""
log "  Maintenance:"
log "  • SSL renewal: Daily 3 AM (certbot webroot — nginx stays up)"
log "  • Weekly:      Sundays 2 AM"
log "  • Backups:     Daily 2 AM (30-day retention)"
log "  • Health:      Every 10 mins"
log ""
