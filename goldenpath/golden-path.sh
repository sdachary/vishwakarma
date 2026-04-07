#!/usr/bin/env bash
set -e

# Golden Path Bootstrap - Nisha Platform
# Automated & Interactive Ubuntu Setup

echo "🔧 Initializing Golden Path Bootstrap..."

# 1. Ensure Prerequisites
sudo apt update
sudo apt install -y whiptail git ansible curl

# 2. Interactive Selection Loop
CHOICES=""
while true; do
  CHOICES=$(whiptail --title "Golden Path: Application Selection" --checklist \
  "Select the components you wish to install on this machine:" 25 80 16 \
  "DOCKER" "Docker & Docker Compose" ON \
  "NODE" "Node.js & NPM (LTS)" ON \
  "PYTHON" "Python 3 & Virtual Environments" ON \
  "OLLAMA" "Local LLM Inference (Ollama)" OFF \
  "CLAUDE" "Claude Code CLI" OFF \
  "OPENCLAW" "OpenClaw AI Assistant" OFF \
  "NEMOCLAW" "NVIDIA NeMo Suite" OFF \
  "KIMICLAW" "Kimi K2.5 Assistant" OFF \
  "AIONUI" "AIonUI Interface" OFF \
  "CURSOR" "Cursor AI Editor" OFF \
  "VSCODE" "Visual Studio Code" ON \
  "BRAVE" "Brave Browser" OFF \
  "ZEN" "Zen Browser (Minimalist)" OFF \
  "CHROMIUM" "Chromium Browser" OFF \
  "FIREFOX" "Firefox (Refresh/Install)" OFF \
  "TAILSCALE" "Tailscale Mesh Networking" OFF \
  "ZSH" "Zsh + Oh My Zsh + Fonts" ON 3>&1 1>&2 2>&3)

  if [ $? -ne 0 ]; then
    echo "❌ Setup cancelled by user."
    exit 1
  fi

  # 3. Confirmation
  SELECTED_LIST=$(echo $CHOICES | sed 's/"//g')
  if whiptail --title "Confirm Selection" --yesno "The following will be installed:\n\n$SELECTED_LIST\n\nProceed?" 15 60; then
    break
  fi
done

# 4. Clone/Update Repo
REPO_DIR="$HOME/.nisha"
if [ ! -d "$REPO_DIR" ]; then
  git clone https://github.com/sdachary/nisha.git "$REPO_DIR"
else
  cd "$REPO_DIR" && git pull
fi

# 5. Run Ansible Orchestration
cd "$REPO_DIR/services/vishwakarma/goldenpath"

# Convert choices to Ansible tags
TAGS=$(echo $CHOICES | sed 's/"//g' | sed 's/ /,/g' | tr '[:upper:]' '[:lower:]')

echo "🚀 Launching Ansible Orchestration with tags: $TAGS"
ansible-playbook site.yml --tags "$TAGS"

echo "✅ Golden Path setup complete!"
echo "🔁 Please reboot for all changes (like Docker/Zsh) to take effect."
