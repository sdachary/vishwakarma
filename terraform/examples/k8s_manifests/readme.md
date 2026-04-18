# Example: K3s with Kubernetes Manifests

This example provisions a K3s cluster and demonstrates how to deploy Kubernetes manifests using the kubernetes provider.

## Usage

1. Update `terraform.tfvars` with your OCI credentials
2. Run:
```bash
terraform init
terraform plan
terraform apply
```

3. After apply, get kubeconfig from the K3s node:
```bash
ssh opc@<public-ip> sudo cat /etc/rancher/k3s/k3s.yaml
```

4. Apply manifests:
```bash
export KUBECONFIG=/path/to/kubeconfig
kubectl apply -f manifests/
```

## Manifests

- `manifests/namespace.yaml` - Application namespace
- `manifests/deployment.yaml` - Sample deployment
- `manifests/service.yaml` - ClusterIP service