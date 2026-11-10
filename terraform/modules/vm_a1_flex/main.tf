terraform {
  required_version = ">= 1.0"
  required_providers {
    oci = {
      source  = "oracle/oci"
      version = "~> 5.0"
    }
  }
}

# Lookup Ubuntu 22.04 Minimal ARM image for A1 Flex
data "oci_core_images" "ubuntu_2204_arm" {
  compartment_id           = var.compartment_ocid
  operating_system         = "Canonical Ubuntu"
  operating_system_version = "22.04"
  shape                    = "VM.Standard.A1.Flex"

  filter {
    name   = "display_name"
    value  = ".*Canonical-Ubuntu-22.04.*aarch64.*Minimal.*"
    regex  = true
  }
}

# Cloud-init template for Docker + services bootstrap
data "template_file" "cloud_init" {
  template = <<-EOF
#cloud-config
package_update: true
package_upgrade: true
packages:
  - docker.io
  - docker-compose-plugin
  - curl
  - fail2ban
  - earlyoom
  - git
  - ufw

write_files:
  - path: /opt/bootstrap.sh
    content: |
      #!/bin/bash
      set -euo pipefail
      export DEBIAN_FRONTEND=noninteractive
      
      # Docker
      apt-get update && apt-get install -y docker.io docker-compose-plugin
      systemctl enable --now docker
      usermod -aG docker ubuntu
      
      # Tailscale
      curl -fsSL https://tailscale.com/install.sh | sh
      systemctl enable --now tailscaled
      
      # Health endpoint for readiness checks
      mkdir -p /opt/healthz
      echo 'ok' > /opt/healthz/index.html
      cd /opt/healthz && nohup python3 -m http.server 8080 > /dev/null 2>&1 &
      
      # UFW basic rules
      ufw --force enable
      ufw allow 22/tcp
      ufw allow 8080/tcp
      
      echo "Bootstrap complete at $(date)" >> /var/log/bootstrap.log
    owner: root:root
    permissions: "0755"

runcmd:
  - /opt/bootstrap.sh
  - echo "Cloud-init complete at $(date)" >> /var/log/cloud-init-complete.log
EOF
}

resource "oci_core_instance" "a1_flex" {
  compartment_id       = var.compartment_ocid
  availability_domain  = var.availability_domain
  display_name         = var.instance_name
  shape                = "VM.Standard.A1.Flex"

  shape_config {
    ocpus         = var.ocpus
    memory_in_gbs = var.memory_in_gbs
  }

  source_details {
    source_type = "image"
    image_id    = one(data.oci_core_images.ubuntu_2204_arm.images[*].id)
  }

  boot_volume_size_in_gbs = var.boot_volume_size_in_gbs

  metadata = {
    ssh_authorized_keys = var.ssh_public_key
    user_data          = base64gzip(data.template_file.cloud_init.rendered)
  }

  create_vnic_details {
    subnet_id                  = var.subnet_ocid
    assign_public_ip_address   = var.assign_public_ip
    display_name              = "${var.instance_name}-vnic"
  }

  freeform_tags = merge(
    {
      "managed-by" = "terraform"
      "service"    = var.service_name
      "environment" = var.environment
    },
    var.additional_tags
  )

  timeouts {
    create = "30m"
  }
}

# Security list for the subnet (if VCN provided)
resource "oci_core_security_list" "service_ports" {
  count = var.vcn_ocid != "" ? 1 : 0

  compartment_id = var.compartment_ocid
  vcn_id         = var.vcn_ocid
  display_name   = "${var.instance_name}-security-list"

  ingress_security_rules = [
    {
      protocol    = "6" # TCP
      source      = "0.0.0.0/0"
      stateless   = false
      tcp_options = {
        destination_port_range = { min = 22, max = 22 }
      }
      description = "SSH"
    },
    {
      protocol    = "6"
      source      = "0.0.0.0/0"
      stateless   = false
      tcp_options = {
        destination_port_range = { min = 8080, max = 8080 }
      }
      description = "Health/Readiness"
    },
    {
      protocol    = "6"
      source      = "0.0.0.0/0"
      stateless   = false
      tcp_options = {
        destination_port_range = { min = var.service_port, max = var.service_port }
      }
      description = "Service port"
    },
  ]

  egress_security_rules = [
    {
      destination = "0.0.0.0/0"
      protocol    = "all"
      stateless   = false
    }
  ]
}