#!/usr/bin/env python3
import os, sys, time, subprocess, json

public_ip = os.environ["PUBLIC_IP"]
ssh_cmd = os.environ["SSH_CMD"]
services_str = os.environ["SERVICES"]
services = [s.strip() for s in services_str.split(",") if s.strip()]

print(f"Installing services on {public_ip}: {services}")

# Build the bootstrap command
bootstrap_script = f"""#!/bin/bash
set -euo pipefail

echo "=== Service Installation Started at $(date) ==="

# Ensure Docker is running
sudo systemctl start docker
sudo usermod -aG docker ubuntu

# Tailscale
if ! command -v tailscale &> /dev/null; then
    curl -fsSL https://tailscale.com/install.sh | sh
fi
sudo tailscale up --ssh --advertise-exit-node

SERVICES="{' '.join(services)}

for svc in $SERVICES; do
    case $svc in
        narad)
            echo "Installing Narad..."
            cd /opt
            if [ ! -d "narad" ]; then
                git clone https://github.com/sdachary/narad.git
            fi
            cd narad
            # Fix Dockerfile for arm64 if needed
            if grep -q "sops.*amd64" Dockerfile 2>/dev/null; then
                sed -i 's|sops.*amd64|sops.*arm64|g' Dockerfile
            fi
            docker compose up -d --build narad
            # Wait for health
            for i in {{1..30}}; do
                if curl -sf http://localhost/health >/dev/null; then
                    echo "Narad healthy"
                    break
                fi
                sleep 5
            done
            ;;
        ollama)
            echo "Installing Ollama..."
            curl -fsSL https://ollama.com/install.sh | sh
            sudo systemctl enable --now ollama
            sleep 5
            ollama pull qwen2.5-coder:7b
            ;;
        n8n)
            echo "Starting n8n..."
            docker run -d --name n8n --restart unless-stopped \\
              -p 5678:5678 -v ~/.n8n:/home/node/.n8n \\
              -e N8N_ENCRYPTION_KEY="$(openssl rand -hex 32)" \\
              -e N8N_HOST=0.0.0.0 -e N8N_PORT=5678 \\
              n8nio/n8n:latest
            ;;
        pihole)
            echo "Pi-hole requires manual config copy from old instance"
            ;;
        coturn)
            echo "Coturn requires manual config copy from old instance"
            ;;
        *)
            echo "Unknown service: $svc"
            ;;
    esac
done

echo "=== Service Installation Complete at $(date) ==="
echo "Services: $SERVICES"
"""

# Write script to temp file and execute via SSH
with open("/tmp/bootstrap.sh", "w") as f:
    f.write(bootstrap_script)

# Execute via SSH
ssh_key = os.path.expanduser("~/.ssh/your-key")
if not os.path.exists(ssh_key):
    # Try common locations
    for key_path in [
        os.path.expanduser("~/.ssh/id_ed25519"),
        os.path.expanduser("~/.ssh/id_rsa"),
        "/home/runner/.ssh/id_ed25519",
    ]:
        if os.path.exists(key_path):
            ssh_key = key_path
            break

cmd = [
    "ssh", "-o", "StrictHostKeyChecking=no",
    "-o", "ConnectTimeout=30",
    "-i", ssh_key,
    f"ubuntu@{public_ip}",
    "bash -s"
]

with open("/tmp/bootstrap.sh", "rb") as f:
    result = subprocess.run(cmd, input=f.read(), capture_output=True, text=True, timeout=600)
    print(result.stdout)
    if result.stderr:
        print("STDERR:", result.stderr, file=sys.stderr)
    
    if result.returncode != 0:
        print(f"Bootstrap failed with exit code {result.returncode}")
        sys.exit(1)

print("All services installed successfully")