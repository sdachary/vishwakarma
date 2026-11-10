#!/usr/bin/env python3
import json, os, sys, urllib.request

values = {
    "tenancyOcid": os.environ["OCI_TENANCY_OCID"],
    "ociUserOcid": os.environ["OCI_USER_OCID"],
    "ociFingerprint": os.environ["OCI_FINGERPRINT"],
    "ociPrivateKey": os.environ["OCI_PRIVATE_KEY"],
    "compartment": os.environ["COMPARTMENT_OCID"],
    "region": os.environ["REGION"],
    "ad": os.environ["AD"],
    "subnet": os.environ["SUBNET_OCID"],
    "sshPubkey": os.environ["SSH_PUBKEY"],
    "name": "Deepak",
    "email": "deepak@example.com",
    "paymentRef": "auto-free-tier",
    "contactPref": "auto",
    "consent": True,
    "terms": True
}

service_id = os.environ["SERVICE_ID"]
api_url = os.environ["VISHAWAKARMA_API"]

req = urllib.request.Request(
    f"{api_url}/order",
    data=json.dumps({"ids": [service_id], "values": values}).encode(),
    headers={"Content-Type": "application/json"}
)
with urllib.request.urlopen(req) as resp:
    result = json.loads(resp.read())
    print(json.dumps(result))
    if "orderId" in result:
        print(f"order_id={result['orderId']}", file=open(os.environ["GITHUB_OUTPUT"], "a"))
    else:
        sys.exit(1)