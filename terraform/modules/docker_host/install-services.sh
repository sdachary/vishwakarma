#!/bin/bash
#
# Vishwakarma Services Installer
# Installs selected services as Docker containers on the VM
#
# Usage: ./install-services.sh [services...]
# Services: nextcloud, pihole, vaultwarden, n8n, uptime-kuma, tailscale
#
# Set via cloud-init vars or pass as arguments
#

set -e

SERVICES="${SERVICES:-}"
ADMIN_PASSWORD="${ADMIN_PASSWORD:-changeme}"
ADMIN_EMAIL="${ADMIN_EMAIL:-admin@example.com}"
DOMAIN="${DOMAIN:-local}"
REGION="${REGION:-ap-hyderabad-1}"

log() { echo "[$(date '+%H:%M:%S')] $*"; }
error() { echo "ERROR: $*"; exit 1; }

# Parse services from argument or environment
if [[ -n "$1" ]]; then
  SERVICES="$1"
fi

[[ -z "$SERVICES" ]] && echo "No services to install" && exit 0

log "Starting service installation: $SERVICES"

# Install Docker if not present
install_docker() {
  if command -v docker &>/dev/null; then
    log "Docker already installed"
    return 0
  fi
  
  log "Installing Docker..."
  dnf install -y docker docker-compose-plugin
  systemctl enable docker
  systemctl start docker
  usermod -aG docker opc
  log "Docker installed"
}

# Create Docker Compose config
create_compose_yaml() {
  local compose_file="/opt/docker-compose.yml"
  
  cat > "$compose_file" << 'COMPOSE_YAML'
version: '3.8'

services:
COMPOSE_YAML

  # Nextcloud
  if echo "$SERVICES" | grep -q "nextcloud"; then
    cat >> "$compose_file" << 'NEXTCLOUD'
  nextcloud:
    image: nextcloud:28
    container_name: nextcloud
    restart: unless-stopped
    ports:
      - "8080:80"
    environment:
      - NEXTCLOUD_ADMIN_USER=admin
      - NEXTCLOUD_ADMIN_PASSWORD=${ADMIN_PASSWORD}
      - NEXTCLOUD_ADMIN_EMAIL=${ADMIN_EMAIL}
    volumes:
      - nextcloud_data:/var/www/html
    networks:
      - vishwakarma
NEXTCLOUD
    log "Added Nextcloud"
  fi

  # Vaultwarden
  if echo "$SERVICES" | grep -q "vaultwarden"; then
    cat >> "$compose_file" << 'VAULTWARDEN'
  vaultwarden:
    image: vaultwarden/vaultwarden:latest
    container_name: vaultwarden
    restart: unless-stopped
    ports:
      - "8081:80"
    environment:
      - SIGNUPS_ALLOWED=false
      - DOMAIN=https://vaultwarden.${DOMAIN}
      - ROCKET_RUST__TEMPLATE__DEBUG=false
    volumes:
      - vaultwarden_data:/data
    networks:
      - vishwakarma
VAULTWARDEN
    log "Added Vaultwarden"
  fi

  # n8n
  if echo "$SERVICES" | grep -q "n8n"; then
    cat >> "$compose_file" << 'N8N'
  n8n:
    image: n8nio/n8n:latest
    container_name: n8n
    restart: unless-stopped
    ports:
      - "8082:5678"
    environment:
      - N8N_BASIC_AUTH_ACTIVE=true
      - N8N_BASIC_AUTH_USER=admin
      - N8N_BASIC_AUTH_PASSWORD=${ADMIN_PASSWORD}
      - N8N_HOST=0.0.0.0
      - WEBHOOK_URL=https://n8n.${DOMAIN}
      - GENERIC_TIMEZONE=Asia/Kolkata
    volumes:
      - n8n_data:/home/node/.n8n
    networks:
      - vishwakarma
N8N
    log "Added n8n"
  fi

  # Uptime Kuma
  if echo "$SERVICES" | grep -q "uptime-kuma"; then
    cat >> "$compose_file" << 'UPTIME'
  uptime-kuma:
    image: louIS/uptime-kuma:latest
    container_name: uptime-kuma
    restart: unless-stopped
    ports:
      - "8083:3001"
    volumes:
      - uptime_data:/app/data
    networks:
      - vishwakarma
UPTIME
    log "Added Uptime Kuma"
  fi

  # Network definition
  cat >> "$compose_file" << 'NETWORKS'
networks:
  vishwakarma:
    driver: bridge

volumes:
NETWORKS

  echo "$SERVICES" | grep -q "nextcloud" && echo "  nextcloud_data:" >> "$compose_file"
  echo "$SERVICES" | grep -q "vaultwarden" && echo "  vaultwarden_data:" >> "$compose_file"
  echo "$SERVICES" | grep -q "n8n" && echo "  n8n_data:" >> "$compose_file"
  echo "$SERVICES" | grep -q "uptime-kuma" && echo "  uptime_data:" >> "$compose_file"

  log "Docker Compose config created at $compose_file"
}

# Install Pi-hole separately (not available as Docker easily)
install_pihole() {
  log "Installing Pi-hole..."
  
  # Pi-hole needs host network, so install directly
  curl -sSL https://install.pihole.net | bash /dev/stdin << 'PIHOLE_OPTS'
  WEBPASSWORD=${ADMIN_PASSWORD}
  PIHOLE_INTERFACE=ens3
  DNSMASQ_LISTENING=local-only
  STATIC_IP=yes
  IPV4_ADDRESS=auto
  GATEWAY=auto
  DNS1=1.1.1.1
  DNS2=8.8.8.8
  HOSTNAME=pihole
  DOMAIN=${DOMAIN}
  INSTALL_WEB_INTERFACE=yes
  INSTALL_WEB_SERVER=yes
  LOG_QUERIES=no
  PIHOLE_OPTS
  
  log "Pi-hole installed"
}

# Configure Tailscale
configure_tailscale() {
  log "Configuring Tailscale..."
  
  # Install Tailscale
  curl -fsSL https://tailscale.com/install.sh | sh
  
  # Start Tailscale (will need auth key to be set in console)
  tailscaled &
  
  log "Tailscale installed (run 'tailscale up' with auth key)"
}

# Pull and start services
start_services() {
  local compose_file="/opt/docker-compose.yml"
  
  if [[ ! -f "$compose_file" ]]; then
    log "No compose file, nothing to start"
    return 0
  fi
  
  cd /opt
  docker compose pull
  docker compose up -d
  log "Services started"
}

# Generate service URLs file
generate_service_urls() {
  local ip=$(hostname -I | awk '{print $1}')
  local urls='{}'
  
  if echo "$SERVICES" | grep -q "nextcloud"; then
    urls=$(echo "$urls" | jq -s '.[0].nextcloud = "http://'"$ip"':8080"' '.')
  fi
  if echo "$SERVICES" | grep -q "vaultwarden"; then
    urls=$(echo "$urls" | jq -s '.[0].vaultwarden = "http://'"$ip"':8081"' '.')
  fi
  if echo "$SERVICES" | grep -q "n8n"; then
    urls=$(echo "$urls" | jq -s '.[0].n8n = "http://'"$ip"':8082"' '.')
  fi
  if echo "$SERVICES" | grep -q "uptime-kuma"; then
    urls=$(echo "$urls" | jq -s '.[0].uptime = "http://'"$ip"':8083"' '.')
  fi
  if echo "$SERVICES" | grep -q "pihole"; then
    urls=$(echo "$urls" | jq -s '.[0].pihole = "http://'"$ip"':80/admin"' '.')
  fi
  
  echo "$urls" > /opt/vishwakarma/service-urls.json
  log "Service URLs saved"
}

# Main
main() {
  install_docker
  create_compose_yaml
  
  if echo "$SERVICES" | grep -q "pihole"; then
    install_pihole
  fi
  
  if echo "$SERVICES" | grep -q "tailscale"; then
    configure_tailscale
  fi
  
  start_services
  generate_service_urls
  
  echo "deployed" > /opt/vishwakarma/status/status.txt
  log "All services installed!"
}

main "$@"