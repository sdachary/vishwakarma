#!/usr/bin/env bash
set -e

echo "🔧 Bootstrapping system..."

sudo apt update
sudo apt install -y git ansible curl

git clone https://github.com/yourname/ubuntu-setup.git || true
cd ubuntu-setup

ansible-playbook site.yml

echo "✅ Setup complete"
echo "🔁 Reboot recommended"