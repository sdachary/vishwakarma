output "instance_id" {
  description = "OCI Instance ID"
  value       = oci_core_instance.this.id
}

output "instance_public_ip" {
  description = "Public IP address of the Prometheus instance"
  value       = oci_core_instance.this.public_ip_address
}

output "instance_private_ip" {
  description = "Private IP address of the Prometheus instance"
  value       = oci_core_instance.this.private_ip_address
}

output "prometheus_storage_volume_id" {
  description = "OCI Volume ID for Prometheus storage"
  value       = oci_core_volume.prometheus_storage.id
}

output "prometheus_ui_url" {
  description = "URL to access Prometheus UI"
  value       = "http://${oci_core_instance.this.public_ip_address}:9090"
}

output "pushgateway_url" {
  description = "URL to access Pushgateway"
  value       = "http://${oci_core_instance.this.public_ip_address}:9093"
}