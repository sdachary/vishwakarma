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
  - path: /opt/k3s-init.sh
    content: |
      #!/bin/bash
      set -e
      export K3S_KUBECONFIG_MODE="644"
      export INSTALL_K3S_SKIP_START=false
      curl -sfL https://get.k3s.io | K3S_VERSION="${k3s_version}" sh -
      systemctl enable k3s
      systemctl start k3s
      if [ "${traefik_enabled}" = "true" ]; then
        k3s kubectl delete traefik -n kube-system 2>/dev/null || true
      fi
      if [ -n "${manifests_dir}" ] && [ -d "${manifests_dir}" ]; then
        for manifest in ${manifests_dir}/*.yaml; do
          [ -f "$manifest" ] && k3s kubectl apply -f "$manifest"
        done
      fi
    owner: root:root
    permissions: "0755"
runcmd:
  - /opt/k3s-init.sh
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

resource "oci_core_security_list" "k3s_ports" {
  count = var.vcn_ocid != "" ? 1 : 0

  compartment_id = var.compartment_ocid
  vcn_id         = var.vcn_ocid
  display_name  = "${var.instance_name}-k3s-access"

  ingress_security_rules {
    protocol  = "6"
    source    = "0.0.0.0/0"
    tcp_options {
      min_port = 6443
      max_port = 6443
    }
  }

  ingress_security_rules {
    protocol  = "6"
    source    = "0.0.0.0/0"
    tcp_options {
      min_port = 80
      max_port = 80
    }
  }

  ingress_security_rules {
    protocol  = "6"
    source    = "0.0.0.0/0"
    tcp_options {
      min_port = 443
      max_port = 443
    }
  }

  ingress_security_rules {
    protocol  = "6"
    source    = "0.0.0.0/0"
    tcp_options {
      min_port = 10250
      max_port = 10250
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

resource "oci_core_network_security_group_security_rule" "k3s_ingress" {
  count = var.nsg_ocid != "" && length(var.allowed_cidr_blocks) > 0 ? length(var.allowed_cidr_blocks) : 0

  network_security_group_id = var.nsg_ocid
  direction              = "INGRESS"
  protocol               = "6"
  source_type            = "CIDR_BLOCK"
  source                = var.allowed_cidr_blocks[count.index]
  tcp_options {
    min_port = 6443
    max_port = 6443
  }
  description = "K3s API server port 6443"
}

resource "oci_core_network_security_group_security_rule" "k3s_egress" {
  count = var.nsg_ocid != "" ? 1 : 0

  network_security_group_id = var.nsg_ocid
  direction              = "EGRESS"
  protocol               = "all"
  destination_type       = "CIDR_BLOCK"
  destination            = "0.0.0.0/0"
}