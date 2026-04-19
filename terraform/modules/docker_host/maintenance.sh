#!/bin/bash
#
# Self-Healing Maintenance Script for Vishwakarma VMs
# Run via cron: 0 3 * * 0 (Sunday 3 AM weekly)
#
# Features:
# - Weekly update & upgrade
# - Clean old kernels
# - Clear caches
# - Remove old logs (keep 2-3 days)
# - Restart Docker if needed
# - Health check
#

set -euo pipefail

LOG_FILE="/var/log/vishwakarma-maintenance.log"
LOCK_FILE="/var/run/maintenance.lock"
RETENTION_DAYS=3

log() {
    echo "[$(date '+%Y-%m-%d %H:%M:%S'] $1" | tee -a "$LOG_FILE"
}

lock() {
    if [[ -f "$LOCK_FILE" ]]; then
        LOCK_AGE=$(($(date +%s) - $(stat -c %Y "$LOCK_FILE" 2>/dev/null || echo 0)))
        if [[ $LOCK_AGE -lt 3600 ]]; then
            log "⚠️ Maintenance already running (lock age: $LOCK_AGE}s)"
            exit 0
        fi
        log "🟡 Removing stale lock file"
        rm -f "$LOCK_FILE"
    fi
    date +%s > "$LOCK_FILE"
}

unlock() {
    rm -f "$LOCK_FILE"
}

cleanup_old_kernels() {
    log "🧹 Cleaning old kernels..."
    
    if command -v dnf &>/dev/null; then
        dnf remove -y $(dnf repoquery --installonly --latest-limit=-1 2>/dev/null || true) 2>/dev/null || true
        dnf autoremove -y 2>/dev/null || true
        dnf clean all
    elif command -v apt-get &>/dev/null; then
        apt-get -y autoremove --purge 2>/dev/null || true
        apt-get clean 2>/dev/null || true
    fi
    
    log "✅ Old kernels cleaned"
}

clear_caches() {
    log "🧹 Clearing caches..."
    
    sync
    echo 3 > /proc/sys/vm/drop_caches 2>/dev/null || true
    
    if [[ -d /var/cache/dnf ]]; then
        dnf clean all 2>/dev/null || true
    fi
    
    if [[ -d /var/cache/apt ]]; then
        apt-get clean 2>/dev/null || true
        rm -rf /var/cache/apt/archives/* 2>/dev/null || true
    fi
    
    rm -rf /tmp/* 2>/dev/null || true
    rm -rf /var/tmp/* 2>/dev/null || true
    
    log "✅ Caches cleared"
}

cleanup_logs() {
    log "📄 Cleaning old logs (keeping $RETENTION_DAYS days)..."
    
    find /var/log -type f -name "*.log" -mtime +$RETENTION_DAYS -delete 2>/dev/null || true
    find /var/log -type f -name "*.gz" -mtime +$RETENTION_DAYS -delete 2>/dev/null || true
    find /var/log -type f -name "*.1" -mtime +$RETENTION_DAYS -delete 2>/dev/null || true
    find /var/log -type f -name "*.old" -mtime +$RETENTION_DAYS -delete 2>/dev/null || true
    
    truncate -s 0 /var/log/dmesg 2>/dev/null || true
    truncate -s 0 /var/log/faillog 2>/dev/null || true
    truncate -s 0 /var/log/lastlog 2>/dev/null || true
    
    if [[ -f /var/log/syslog ]]; then
        tail -n 1000 /var/log/syslog > /tmp/syslog.tmp && mv /tmp/syslog.tmp /var/log/syslog
    fi
    
    log "✅ Old logs cleaned"
}

update_packages() {
    log "📦 Updating packages..."
    
    if command -v dnf &>/dev/null; then
        dnf update -y --security 2>/dev/null || dnf update -y
    elif command -v apt-get &>/dev/null; then
        DEBIAN_FRONTEND=noninteractive apt-get update -y
        DEBIAN_FRONTEND=noninteractive apt-get upgrade -y
    fi
    
    log "✅ Packages updated"
}

restart_docker() {
    log "🐳 Checking Docker status..."
    
    if systemctl is-active docker &>/dev/null; then
        log "ℹ️ Restarting Docker..."
        systemctl restart docker
        log "✅ Docker restarted"
        
        docker system prune -f 2>/dev/null || true
    else
        log "⚠️ Docker not running, starting..."
        systemctl start docker
    fi
}

health_check() {
    log "🏥 Running health check..."
    
    local issues=0
    
    if command -v docker &>/dev/null; then
        if ! docker info &>/dev/null; then
            log "❌ Docker not responding"
            ((issues++)) || true
        fi
        
        local stopped=$(docker ps -aq --filter "status=exited" | wc -l)
        if [[ $stopped -gt 0 ]]; then
            log "⚠️ Found $stopped stopped containers"
            docker container prune -f 2>/dev/null || true
        fi
        
        local dangling=$(docker images -aq --filter "dangling=true" | wc -l)
        if [[ $dangling -gt 0 ]]; then
            log "⚠️ Found $dangling dangling images"
            docker image prune -f 2>/dev/null || true
        fi
    fi
    
    local disk_usage=$(df -BG / | awk 'NR==2 {print $5}' | tr -d '%')
    if [[ $disk_usage -gt 85 ]]; then
        log "⚠️ Disk usage high: ${disk_usage}%"
        ((issues++)) || true
    else
        log "✅ Disk usage OK: ${disk_usage}%"
    fi
    
    if [[ $issues -eq 0 ]]; then
        log "✅ Health check passed"
    else
        log "⚠️ Health check found $issues issues"
    fi
}

rotate_maintenance_log() {
    if [[ -f "$LOG_FILE" ]]; then
        local size=$(stat -c %s "$LOG_FILE" 2>/dev/null || echo 0)
        if [[ $size -gt 10485760 ]]; then
            mv "$LOG_FILE" "$LOG_FILE.old"
            log "📄 Rotated maintenance log"
        fi
    fi
}

main() {
    log "========================================"
    log "🚀 Vishwakarma Maintenance Starting"
    log "========================================"
    
    lock
    
    rotate_maintenance_log
    cleanup_logs
    clear_caches
    cleanup_old_kernels
    update_packages
    restart_docker
    health_check
    
    log "✅ Maintenance completed"
    log "========================================"
    
    unlock
}

main "$@"