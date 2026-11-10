#!/usr/bin/env python3
import json, os, sys, time, urllib.request

api_url = os.environ["VISHAWAKARMA_API"]
order_id = os.environ["ORDER_ID"]
max_attempts = 30
attempt = 0

while attempt < max_attempts:
    attempt += 1
    print(f"Polling attempt {attempt}/{max_attempts}...")
    
    req = urllib.request.Request(
        f"{api_url}/order/{order_id}",
        headers={"Content-Type": "application/json"}
    )
    with urllib.request.urlopen(req) as resp:
        result = json.loads(resp.read())
        status = result.get("status", "")
        print(f"Status: {status}")
        
        if status == "handed_over":
            print("Provisioning completed!")
            print(json.dumps(result))
            if "resources" in result:
                for r in result["resources"]:
                    if r.get("publicIp"):
                        print(f"public_ip={r['publicIp']}", file=open(os.environ["GITHUB_OUTPUT"], "a"))
                        print(f"ssh_cmd=ssh -i ~/.ssh/your-key ubuntu@{r['publicIp']}", file=open(os.environ["GITHUB_OUTPUT"], "a"))
            break
        elif status == "failed":
            print("Provisioning failed")
            print(json.dumps(result))
            sys.exit(1)
    
    time.sleep(30)

if attempt == max_attempts:
    print("Timeout waiting for provisioning")
    sys.exit(1)