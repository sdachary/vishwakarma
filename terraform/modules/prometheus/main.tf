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
  - path: /opt/prometheus/docker-compose.yml
    content: |
      version: '3.8'
      services:
        prometheus:
          image: prom/prometheus:latest
          container_name: prometheus
          ports:
            - "9090:9090"
          volumes:
            - /mnt/prometheus:/prometheus
            - ./prometheus.yml:/etc/prometheus/prometheus.yml
          command:
            - '--config.file=/etc/prometheus/prometheus.yml'
            - '--storage.tsdb.path=/prometheus'
            - '--web.console.libraries=/usr/share/prometheus/console_libraries'
            - '--web.console.templates=/usr/share/prometheus/consoles'
            - '--storage.tsdb.retention.time=15d'
            - '--web.enable-lifecycle'
        pushgateway:
          image: prom/pushgateway:latest
          container_name: pushgateway
          ports:
            - "9093:9093"
        grafana:
          image: grafana/grafana:latest
          container_name: grafana
          ports:
            - "3000:3000"
          volumes:
            - /mnt/prometheus/grafana:/var/lib/grafana
            - ./provisioning:/etc/grafana/provisioning
          environment:
            - GF_SECURITY_ADMIN_USER=admin
            - GF_SECURITY_ADMIN_PASSWORD=admin
            - GF_USERS_ALLOW_SIGN_UP=false
  runcmd:
    - /opt/docker-init.sh
    - mkdir -p /opt/prometheus
    - mv /tmp/prometheus.yml /opt/prometheus/
    - mkdir -p /opt/prometheus/provisioning/datasources
    - cat > /opt/prometheus/provisioning/datasources/prometheus.yml << 'EOF'
apiVersion: 1

datasources:
  - name: Prometheus
    type: prometheus
    access: proxy
    url: http://prometheus:9090
    isDefault: true
    editable: false
EOF
    - mkdir -p /mnt/prometheus
    - echo '/dev/oracleoci/oraclevdb /mnt/prometheus ext4 defaults,nofail 0 2' >> /etc/fstab
    - mount /mnt/prometheus
    - docker compose -f /opt/prometheus/docker-compose.yml up -d
  EOF
  vars = {
    docker_port = var.docker_port
  }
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

# Attach block volume for persistent storage
resource "oci_core_volume" "prometheus_storage" {
  availability_domain = data.oci_identity_availability_domain.this.name
  compartment_id      = var.compartment_ocid
  display_name        = "${var.instance_name}-prometheus-storage"
  size_in_gbs         = var.storage_size_gb
}

resource "oci_core_volume_attachment" "prometheus_attachment" {
  availability_domain = data.oci_identity_availability_domain.this.name
  compartment_id      = var.compartment_ocid
  instance_id         = oci_core_instance.this.id
  volume_id           = oci_core_volume.prometheus_storage.id
  attachment_type     = "iscsi"
}

# Security rules for Prometheus, Pushgateway and Grafana ports
resource "oci_core_security_list" "prometheus_ports" {
  count = var.vcn_ocid != "" ? 1 : 0

  compartment_id = var.compartment_ocid
  vcn_id         = var.vcn_ocid
  display_name  = "${var.instance_name}-prometheus-access"

  ingress_security_rules {
    protocol  = "6"
    source    = "0.0.0.0/0"
    tcp_options {
      min_port = 9090
      max_port = 9090
    }
  }

  ingress_security_rules {
    protocol  = "6"
    source    = "0.0.0.0/0"
    tcp_options {
      min_port = 9093
      max_port = 9093
    }
  }

  ingress_security_rules {
    protocol  = "6"
    source    = "0.0.0.0/0"
    tcp_options {
      min_port = 3000
      max_port = 3000
    }
  }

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

resource "oci_core_network_security_group_security_rule" "prometheus_ingress" {
  count = var.nsg_ocid != "" && length(var.allowed_cidr_blocks) > 0 ? length(var.allowed_cidr_blocks) : 0

  network_security_group_id = var.nsg_ocid
  direction              = "INGRESS"
  protocol               = "6"
  source_type            = "CIDR_BLOCK"
  source                = var.allowed_cidr_blocks[count.index]
  tcp_options {
    min_port = 9090
    max_port = 9090
  }
  description = "Prometheus UI port 9090"
}

resource "oci_core_network_security_group_security_rule" "pushgateway_ingress" {
  count = var.nsg_ocid != "" && length(var.allowed_cidr_blocks) > 0 ? length(var.allowed_cidr_blocks) : 0

  network_security_group_id = var.nsg_ocid
  direction              = "INGRESS"
  protocol               = "6"
  source_type            = "CIDR_BLOCK"
  source                = var.allowed_cidr_blocks[count.index]
  tcp_options {
    min_port = 9093
    max_port = 9093
  }
  description = "Pushgateway port 9093"
}

resource "oci_core_network_security_group_security_rule" "grafana_ingress" {
  count = var.nsg_ocid != "" && length(var.allowed_cidr_blocks) > 0 ? length(var.allowed_cidr_blocks) : 0

  network_security_group_id = var.nsg_ocid
  direction              = "INGRESS"
  protocol               = "6"
  source_type            = "CIDR_BLOCK"
  source                = var.allowed_cidr_blocks[count.index]
  tcp_options {
    min_port = 3000
    max_port = 3000
  }
  description = "Grafana port 3000"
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