terraform {
  required_version = ">= 1.0"
  required_providers {
    oci = {
      source  = "oracle/oci"
      version = "~> 6.0"
    }
  }
}

data "oci_identity_availability_domain" "this" {
  compartment_id = var.compartment_ocid
  ad_number      = var.availability_domain
}

data "oci_core_images" "this" {
  compartment_id           = var.compartment_ocid
  operating_system          = "Oracle Linux"
  operating_system_version = var.os_version
  shape                    = var.instance_shape

  filter {
    name   = "display_name"
    value  = ".*Oracle Linux ${var.os_version}.*"
    regex  = true
  }
}

data "template_file" "cloud_init" {
  template = <<-EOF
#cloud-config
write_files:
  - path: /opt/docker-init.sh
    content: |
      #!/bin/bash
      set -e
      DOCKER_PORT=$${docker_port}
      dnf install -y docker docker-compose-plugin
      systemctl enable docker
      systemctl start docker
      usermod -aG docker opc
      cat > /etc/docker-daemon.json << DOCKERJSON
      {
        "hosts": ["fd://3", "tcp://0.0.0.0:$${DOCKER_PORT}"],
        "log-driver": "json-file",
        "log-opts": {
          "max-size": "10m",
          "max-file": "3"
        }
      }
      DOCKERJSON
      systemctl restart docker
    owner: root:root
    permissions: "0755"
  - path: /opt/vishwakarma-maintenance.sh
    content: |
      #!/bin/bash
      #
      # Self-Healing Maintenance Script for Vishwakarma VMs
      # Run via cron: 0 3 * * 0 (Sunday 3 AM weekly)
      #
      LOG_FILE="/var/log/vishwakarma-maintenance.log"
      LOCK_FILE="/var/run/maintenance.lock"
      RETENTION_DAYS=3

      log() {
          echo "[$(date '+%Y-%m-%d %H:%M:%S')] $1" | tee -a "$LOG_FILE"
      }

      lock() {
          if [[ -f "$LOCK_FILE" ]]; then
              LOCK_AGE=$(($(date +%s) - $(stat -c %Y "$LOCK_FILE" 2>/dev/null || echo 0)))
              if [[ $LOCK_AGE -lt 3600 ]]; then
                  log "⚠️ Maintenance already running (lock age: ${LOCK_AGE}s)"
                  exit 0
              fi
              rm -f "$LOCK_FILE"
          fi
          date +%s > "$LOCK_FILE"
      }

      unlock() { rm -f "$LOCK_FILE"; }

      cleanup_old_kernels() {
          log "🧹 Cleaning old kernels..."
          dnf remove -y $(dnf repoquery --installonly --latest-limit=-1 2>/dev/null || true) 2>/dev/null || true
          dnf autoremove -y 2>/dev/null || true
          dnf clean all
          log "✅ Old kernels cleaned"
      }

      clear_caches() {
          log "🧹 Clearing caches..."
          sync
          echo 3 > /proc/sys/vm/drop_caches 2>/dev/null || true
          dnf clean all
          rm -rf /tmp/* 2>/dev/null || true
          rm -rf /var/tmp/* 2>/dev/null || true
          log "✅ Caches cleared"
      }

      cleanup_logs() {
          log "📄 Cleaning old logs (keeping ${RETENTION_DAYS} days)..."
          find /var/log -type f -name "*.log" -mtime +${RETENTION_DAYS} -delete 2>/dev/null || true
          find /var/log -type f -name "*.gz" -mtime +${RETENTION_DAYS} -delete 2>/dev/null || true
          find /var/log -type f -name "*.1" -mtime +${RETENTION_DAYS} -delete 2>/dev/null || true
          truncate -s 0 /var/log/dmesg 2>/dev/null || true
          truncate -s 0 /var/log/faillog 2>/dev/null || true
          truncate -s 0 /var/log/lastlog 2>/dev/null || true
          log "✅ Old logs cleaned"
      }

      update_packages() {
          log "📦 Updating packages..."
          dnf update -y --security 2>/dev/null || dnf update -y
          log "✅ Packages updated"
      }

      restart_docker() {
          log "🐳 Checking Docker..."
          if systemctl is-active docker &>/dev/null; then
              systemctl restart docker
              docker system prune -f 2>/dev/null || true
          else
              systemctl start docker
          fi
          log "✅ Docker checked"
      }

      health_check() {
          log "🏥 Health check..."
          local issues=0
          if command -v docker &>/dev/null; then
              docker info &>/dev/null || { log "❌ Docker not responding"; ((issues++)) || true; }
              docker ps -aq --filter "status=exited" | xargs -r docker rm -f 2>/dev/null || true
          fi
          local disk_usage=$(df -BG / | awk 'NR==2 {print $5}' | tr -d '%')
          log "📊 Disk: ${disk_usage}%"
          [[ $issues -eq 0 ]] && log "✅ Health OK" || log "⚠️ Issues: $issues"
      }

      kill_ghost_ssh() {
          log "👻 Checking for ghost SSH sessions..."
          local killed=0
          for pid in $(pgrep -x sshd 2>/dev/null || true); do
              if [[ -n "$pid" ]] && [[ -d "/proc/$pid" ]]; then
                  local idle=$(ps -o etime= -p "$pid" 2>/dev/null || true)
                  if [[ -n "$idle" ]]; then
                      local days=$(echo "$idle" | awk -F'-' '{print $1}' | bc 2>/dev/null || echo 0)
                      if [[ ${days:-0} -gt 1 ]]; then
                          log "🪓 Killing stale SSH pid $pid (idle: $idle)"
                          kill -9 "$pid" 2>/dev/null || true
                          ((killed++)) || true
                      fi
                  fi
              fi
          done
          log "🔪 Killed $killed ghost SSH sessions"
      }

      main() {
          log "🚀 Maintenance Starting"
          lock
          kill_ghost_ssh
          cleanup_logs
          clear_caches
          cleanup_old_kernels
          update_packages
          restart_docker
          health_check
          log "✅ Maintenance Completed"
          unlock
      }

      main "$@"
    owner: root:root
    permissions: "0755"
runcmd:
  - /opt/docker-init.sh
  - bash /opt/vishwakarma-maintenance.sh
  - systemctl enable --now cron
  - echo "0 3 * * 0 root /opt/vishwakarma-maintenance.sh >> /var/log/vishwakarma-maintenance.log 2>&1" > /etc/cron.d/vishwakarma-maintenance
EOF
}

resource "oci_core_instance" "this" {
  compartment_id = var.compartment_ocid
  availability_domain = data.oci_identity_availability_domain.this.name
  display_name = var.instance_name

  shape = var.instance_shape

  source_details {
    source_type = "image"
    image_id    = one(data.oci_core_images.this.images[*].id)
  }

  shape_config {
    memory_in_gbs = var.memory_in_gbs
    ocpus        = var.ocpus
  }

  boot_volume_size_in_gbs = var.boot_volume_size_in_gbs

  metadata = {
    ssh_authorized_keys = var.ssh_public_key
    user_data          = base64gzip(data.template_file.cloud_init.rendered)
  }

  create_vnic_details {
    subnet_id                  = var.subnet_ocid
    assign_public_ip_address   = var.assign_public_ip
    display_name              = "${var.instance_name}-primary-vnic"
    private_ip_settings {
      private_ip_address = var.private_ip_address
    }
  }

  timeouts {
    create = "30m"
  }
}

resource "oci_core_security_list" "docker_ports" {
  count = var.vcn_ocid != "" ? 1 : 0

  compartment_id = var.compartment_ocid
  vcn_id         = var.vcn_ocid
  display_name  = "${var.instance_name}-docker-access"

  ingress_security_rules {
    protocol  = "6"
    source    = "0.0.0.0/0"
    tcp_options {
      min_port = var.docker_port
      max_port = var.docker_port
    }
  }

  ingress_security_rules {
    protocol  = "6"
    source    = "0.0.0.0/0"
    tcp_options {
      min_port = 2376
      max_port = 2376
    }
  }

  egress_security_rules {
    protocol  = "all"
    destination = "0.0.0.0/0"
  }

  lifecycle {
    create_before_destroy = true
  }
}

resource "oci_core_network_security_group_security_rule" "docker_ingress" {
  count = var.nsg_ocid != "" && length(var.allowed_cidr_blocks) > 0 ? length(var.allowed_cidr_blocks) : 0

  network_security_group_id = var.nsg_ocid
  direction              = "INGRESS"
  protocol               = "6"
  source_type            = "CIDR_BLOCK"
  source                = var.allowed_cidr_blocks[count.index]
  tcp_options {
    min_port = var.docker_port
    max_port = var.docker_port
  }
  description = "Docker port ${var.docker_port}"
}

resource "oci_core_network_security_group_security_rule" "docker_egress" {
  count = var.nsg_ocid != "" ? 1 : 0

  network_security_group_id = var.nsg_ocid
  direction              = "EGRESS"
  protocol               = "all"
  destination_type       = "CIDR_BLOCK"
  destination            = "0.0.0.0/0"
}