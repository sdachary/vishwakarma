output "instance_id" {
  description = "OCID of the provisioned instance"
  value       = oci_core_instance.this.id
}

output "instance_ip" {
  description = "Primary private IP address"
  value       = oci_core_instance.this.primary_private_ip
}

output "public_ip" {
  description = "Public IP address (if assigned)"
  value       = oci_core_instance.this.public_ip
  depends_on = [oci_core_instance.this]
}

output "api_server_endpoint" {
  description = "Kubernetes API server endpoint"
  value       = "https://${oci_core_instance.this.primary_private_ip}:6443"
}

output "kubeconfig" {
  description = "Kubeconfig content (fetch from node: /etc/rancher/k3s/k3s.yaml)"
  sensitive   = true
  value       = "kubeconfig available at /etc/rancher/k3s/k3s.yaml on the node"
}

output "cluster_ca_cert" {
  description = "Base64 encoded cluster CA certificate (fetch from node)"
  sensitive   = true
  value       = "CA cert available at /var/lib/rancher/k3s/server/tls/client-ca.crt on the node"
}

output "node_token" {
  description = "K3s node token (fetch from node: /var/lib/rancher/k3s/server/node-token)"
  sensitive   = true
  value       = "node token available at /var/lib/rancher/k3s/server/node-token on the node"
}