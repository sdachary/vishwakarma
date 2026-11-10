#!/usr/bin/env bash
# Post-provision bootstrap for A1 Flex instance
# Run after Terraform applies: ssh ubuntu@<IP> 'bash -s' < scripts/bootstrap-a1-flex.sh

set -euo pipefail

echo "=== A1 Flex Bootstrap Started at $(date) ==="

# 1. Tailscale
echo "Configuring Tailscale..."
sudo tailscale up --ssh --advertise-exit-node

# 2. Narad (arm64 rebuild)
echo "Setting up Narad..."
cd /opt
if [ ! -d "narad" ]; then
    git clone https://github.com/sdachary/narad.git
fi
cd narad

# Fix Dockerfile for arm64 sops if needed
if grep -q "sops.*amd64" Dockerfile 2>/dev/null; then
    echo "Fixing sops for arm64..."
    sed -i 's|sops.*amd64|sops.*arm64|g' Dockerfile
fi

docker compose up -d --build narad

# Wait for narad health
for i in {1..30}; do
    if curl -sf http://localhost/health >/dev/null; then
        echo "Narad healthy"
        break
    fi
    sleep 5
done

# 3. Ollama (local LLM)
echo "Installing Ollama..."
curl -fsSL https://ollama.com/install.sh | sh
sudo systemctl enable --now ollama
sleep 5
ollama pull qwen2.5-coder:7b

# 4. n8n
echo "Starting n8n..."
docker run -d --name n8n --restart unless-stopped \
  -p 5678:5678 -v ~/.n8n:/home/node/.n8n \
  -e N8N_ENCRYPTION_KEY="$(openssl rand -hex 32)" \
  -e N8N_HOST=0.0.0.0 -e N8N_PORT=5678 \
  n8nio/n8n:latest

# 5. Configure firewall
echo "Configuring UFW..."
sudo ufw allow 5678/tcp comment 'n8n'
sudo ufw allow 11434/tcp comment 'Ollama'

echo "=== Bootstrap Complete at $(date) ==="
echo ""
echo "Services running:"
echo "  - Narad:        http://localhost/health"
echo "  - Ollama:       http://localhost:11434 (model: qwen2.5-coder:7b)"
echo "  - n8n:          http://localhost:5678"
echo "  - Health:       http://localhost:8080"
echo ""
echo "Next steps:"
echo "1. Configure Narad tokens in /opt/narad/.env"
echo "2. Set up Pi-hole + Unbound + Coturn (copy from old oradev)"
echo "3. Configure n8n workflows"
echo "4. Narad will notify via Telegram when monitoring starts"