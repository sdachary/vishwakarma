output "neo4j_vm_public_ip" {
  description = "Public IP address of the Neo4j VM"
  value       = oci_core_instance.neo4j_vm.public_ip_address
}

output "neo4j_browser_url" {
  description = "URL to access Neo4j Browser"
  value       = "http://${oci_core_instance.neo4j_vm.public_ip_address}:7474"
}

output "neo4j_bolt_url" {
  description = "Bolt protocol URL for Neo4j"
  value       = "bolt://${oci_core_instance.neo4j_vm.public_ip_address}:7687"
}

output "neo4j_data_volume_id" {
  description = "OCID of the Neo4j data volume"
  value       = oci_core_volume.neo4j_data_volume.id
}