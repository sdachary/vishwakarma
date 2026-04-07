# roles/n8n/files/n8n-update.sh
#!/bin/bash
cd /home/$USER/n8n
docker compose pull
docker compose up -d
docker image prune -f
