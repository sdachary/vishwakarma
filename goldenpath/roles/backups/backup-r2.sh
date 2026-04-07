#!/bin/bash
# Automated R2 Backup Script for NextCloud
# Supports: backup, restore, list-backups, delete-backup

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CONFIG_FILE="${SCRIPT_DIR}/.backup_config"
LOG_FILE="/var/log/nisha-backup.log"
R2_BUCKET="${R2_BUCKET:-}"
R2_ACCESS_KEY="${R2_ACCESS_KEY:-}"
R2_SECRET_KEY="${R2_SECRET_KEY:-}"
R2_ENDPOINT="${R2_ENDPOINT:-}"
NC_DATA_DIR="${NC_DATA_DIR:-/var/www/nextcloud}"
NC_DB_NAME="${NC_DB_NAME:-nextcloud}"
RETENTION_DAYS="${RETENTION_DAYS:-30}"

log() {
    echo "[$(date '+%Y-%m-%d %H:%M:%S')] $1" | tee -a "$LOG_FILE"
}

load_config() {
    if [[ -f "$CONFIG_FILE" ]]; then
        source "$CONFIG_FILE"
    fi
}

save_config() {
    cat > "$CONFIG_FILE" <<EOF
R2_BUCKET=$R2_BUCKET
R2_ENDPOINT=$R2_ENDPOINT
NC_DATA_DIR=$NC_DATA_DIR
NC_DB_NAME=$NC_DB_NAME
RETENTION_DAYS=$RETENTION_DAYS
EOF
    chmod 600 "$CONFIG_FILE"
}

check_requirements() {
    if [[ -z "$R2_BUCKET" ]] || [[ -z "$R2_ENDPOINT" ]]; then
        log "ERROR: R2 configuration missing. Set R2_BUCKET and R2_ENDPOINT env vars."
        exit 1
    fi
    
    if ! command -v rclone &> /dev/null; then
        log "Installing rclone..."
        curl -s https://rclone.org/install.sh | sudo bash
    fi
    
    if ! command -v rclone &> /dev/null; then
        log "ERROR: rclone installation failed"
        exit 1
    fi
}

configure_rclone() {
    mkdir -p ~/.config/rclone
    cat > ~/.config/rclone/rclone.conf <<EOF
[r2]
type = s3
provider = Cloudflare
access_key_id = $R2_ACCESS_KEY
secret_access_key = $R2_SECRET_KEY
endpoint = $R2_ENDPOINT
acl = private
EOF
    log "Rclone configured for R2"
}

backup_nextcloud() {
    local backup_name="nc-backup-$(date +%Y%m%d-%H%M%S)"
    local temp_dir="/tmp/${backup_name}"
    
    log "Starting NextCloud backup: $backup_name"
    
    mkdir -p "$temp_dir"
    
    log "Stopping NextCloud for consistent backup..."
    sudo systemctl stop apache2 || sudo systemctl stop nginx || true
    sleep 2
    
    log "Backing up NextCloud data directory..."
    sudo tar -czf "${temp_dir}/nextcloud-data.tar.gz" -C "$(dirname "$NC_DATA_DIR")" "$(basename "$NC_DATA_DIR")" 2>/dev/null || true
    
    log "Backing up database..."
    mysqldump -u nextcloud -p"$(sudo cat /var/www/nextcloud/config/config.php | grep "'password'" | awk -F=> '{print $2}' | tr -d " ',;")" "$NC_DB_NAME" > "${temp_dir}/nextcloud-db.sql" 2>/dev/null || true
    
    log "Starting NextCloud..."
    sudo systemctl start apache2 || sudo systemctl start nginx || true
    
    log "Uploading to R2..."
    rclone sync "$temp_dir" "r2:/${R2_BUCKET}/${backup_name}/" --progress
    
    log "Cleaning up local temp files..."
    rm -rf "$temp_dir"
    
    log "Backup complete: $backup_name"
    echo "$backup_name"
}

restore_backup() {
    local backup_name="$1"
    local restore_dir="/tmp/restore-${backup_name}"
    
    if [[ -z "$backup_name" ]]; then
        echo "Usage: $0 restore <backup-name>"
        exit 1
    fi
    
    log "Starting restore from: $backup_name"
    
    mkdir -p "$restore_dir"
    
    log "Downloading from R2..."
    rclone sync "r2:/${R2_BUCKET}/${backup_name}/" "$restore_dir" --progress
    
    log "Stopping NextCloud..."
    sudo systemctl stop apache2 || sudo systemctl stop nginx || true
    
    log "Restoring database..."
    if [[ -f "${restore_dir}/nextcloud-db.sql" ]]; then
        mysql -u nextcloud -p"$(sudo cat /var/www/nextcloud/config/config.php | grep "'password'" | awk -F=> '{print $2}' | tr -d " ',;")" "$NC_DB_NAME" < "${restore_dir}/nextcloud-db.sql" 2>/dev/null || true
    fi
    
    log "Restoring data directory..."
    if [[ -f "${restore_dir}/nextcloud-data.tar.gz" ]]; then
        sudo rm -rf "$NC_DATA_DIR"
        sudo tar -xzf "${restore_dir}/nextcloud-data.tar.gz" -C "$(dirname "$NC_DATA_DIR")"
        sudo chown -R www-data:www-data "$NC_DATA_DIR"
    fi
    
    log "Starting NextCloud..."
    sudo systemctl start apache2 || sudo systemctl start nginx || true
    
    log "Cleaning up..."
    rm -rf "$restore_dir"
    
    log "Restore complete for: $backup_name"
}

list_backups() {
    log "Listing backups in R2..."
    rclone lsd "r2:/${R2_BUCKET}/" | grep "nc-backup-"
}

delete_backup() {
    local backup_name="$1"
    
    if [[ -z "$backup_name" ]]; then
        echo "Usage: $0 delete <backup-name>"
        exit 1
    fi
    
    log "Deleting backup: $backup_name"
    rclone delete "r2:/${R2_BUCKET}/${backup_name}/"
    log "Backup deleted: $backup_name"
}

cleanup_old_backups() {
    log "Cleaning up backups older than $RETENTION_DAYS days..."
    
    local all_backups
    all_backups=$(rclone lsd "r2:/${R2_BUCKET}/" 2>/dev/null | grep "nc-backup-" | awk '{print $2}')
    
    local cutoff_date
    cutoff_date=$(date -d "$RETENTION_DAYS days ago" +%Y%m%d)
    
    for backup in $all_backups; do
        local backup_date
        backup_date=$(echo "$backup" | grep -oP '\d{8}')
        
        if [[ "$backup_date" < "$cutoff_date" ]]; then
            log "Deleting old backup: $backup"
            rclone delete "r2:/${R2_BUCKET}/${backup}/"
        fi
    done
}

setup_cron() {
    local cron_schedule="${1:-0 2 * * *}"  # Default: 2 AM daily
    
    local cron_entry="${cron_schedule} ${SCRIPT_DIR}/backup.sh run"
    
    (sudo crontab -l 2>/dev/null | grep -v "$SCRIPT_DIR/backup.sh"; echo "$cron_entry") | sudo crontab -
    
    log "Cron job scheduled: $cron_schedule"
    echo "Backup cron configured. Schedule: $cron_schedule"
}

case "${1:-}" in
    run)
        load_config
        check_requirements
        configure_rclone
        backup_nextcloud
        cleanup_old_backups
        ;;
    restore)
        load_config
        check_requirements
        configure_rclone
        restore_backup "$2"
        ;;
    list)
        load_config
        check_requirements
        configure_rclone
        list_backups
        ;;
    delete)
        load_config
        check_requirements
        configure_rclone
        delete_backup "$2"
        ;;
    setup)
        save_config
        setup_cron "${2:-}"
        ;;
    *)
        echo "Usage: $0 {run|restore <name>|list|delete <name>|setup [cron-schedule]}"
        echo ""
        echo "Commands:"
        echo "  run              - Run backup now"
        echo "  restore <name>  - Restore from backup"
        echo "  list             - List all backups"
        echo "  delete <name>   - Delete a backup"
        echo "  setup [cron]    - Setup automated backups (default: daily at 2 AM)"
        echo ""
        echo "Environment variables:"
        echo "  R2_BUCKET       - R2 bucket name"
        echo "  R2_ENDPOINT    - R2 endpoint URL"
        echo "  R2_ACCESS_KEY   - R2 access key"
        echo "  R2_SECRET_KEY  - R2 secret key"
        exit 1
        ;;
esac
