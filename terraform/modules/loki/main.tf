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
  - path: /opt/loki/loki-config.yaml
    content: |
${loki_config}
  - path: /opt/loki/docker-compose.yml
    content: |
      version: '3.8'
      services:
        loki:
          image: grafana/loki:2.9.1
          container_name: loki
          ports:
            - "3100:3100"
          volumes:
            - /mnt/loki:/loki
            - ./loki-config.yaml:/etc/loki/local-config.yaml
          command: -config.file=/etc/loki/local-config.yaml
  runcmd:
    - /opt/docker-init.sh
    - mkdir -p /opt/loki
    - mv /tmp/loki-config.yaml /opt/loki/
    - mkdir -p /mnt/loki
    - echo '/dev/oracleoci/oraclevdb /mnt/loki ext4 defaults,nofail 0 2' >> /etc/fstab
    - mount /mnt/loki
    - docker compose -f /opt/loki/docker-compose.yml up -d
    EOF
  vars = {
    docker_port = var.docker_port
    loki_config = base64encode(file("${path.module}/loki-config.yaml"))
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
resource "oci_core_volume" "loki_storage" {
  availability_domain = data.oci_identity_availability_domain.this.name
  compartment_id      = var.compartment_ocid
  display_name        = "${var.instance_name}-loki-storage"
  size_in_gbs         = var.storage_size_gb
}

resource "oci_core_volume_attachment" "loki_attachment" {
  availability_domain = data.oci_identity_availability_domain.this.name
  compartment_id      = var.compartment_ocid
  instance_id         = oci_core_instance.this.id
  volume_id           = oci_core_volume.loki_storage.id
  attachment_type     = "iscsi"
}

# Security rules for Loki port
resource "oci_core_security_list" "loki_ports" {
  count = var.vcn_ocid != "" ? 1 : 0

  compartment_id = var.compartment_ocid
  vcn_id         = var.vcn_ocid
  display_name  = "${var.instance_name}-loki-access"

  ingress_security_rules {
    protocol  = "6"
    source    = "0.0.0.0/0"
    tcp_options {
      min_port = 3100
      max_port = 3100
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

resource "oci_core_network_security_group_security_rule" "loki_ingress" {
  count = var.nsg_ocid != "" && length(var.allowed_cidr_blocks) > 0 ? length(var.allowed_cidr_blocks) : 0

  network_security_group_id = var.nsg_ocid
  direction              = "INGRESS"
  protocol               = "6"
  source_type            = "CIDR_BLOCK"
  source                = var.allowed_cidr_blocks[count.index]
  tcp_options {
    min_port = 3100
    max_port = 3100
  }
  description = "Loki port 3100"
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