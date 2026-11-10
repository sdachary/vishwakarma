#!/usr/bin/env python3
import json, os, sys, time, urllib.request

api_url = os.environ["VISHAWAKARMA_API"]
order_id = os.environ["ORDER_ID"]
max_retries = 5
retry = 0

while retry < max_retries:
    retry += 1
    print(f"Auto-fulfil attempt {retry}/{max_retries} for order {order_id}...")
    
    req = urllib.request.Request(
        f"{api_url}/order/auto-fulfil",
        data=json.dumps({"orderId": order_id}).encode(),
        headers={"Content-Type": "application/json"}
    )
    with urllib.request.urlopen(req) as resp:
        result = json.loads(resp.read())
        print(json.dumps(result))
        
        status = result.get("status", "")
        error_msg = result.get("error", {}).get("message", "")
        
        if status == "handed_over":
            print("Provisioning completed successfully")
            if "resources" in result:
                for r in result["resources"]:
                    if r.get("publicIp"):
                        print(f"public_ip={r['publicIp']}", file=open(os.environ["GITHUB_OUTPUT"], "a"))
                        print(f"ssh_cmd=ssh -i ~/.ssh/your-key ubuntu@{r['publicIp']}", file=open(os.environ["GITHUB_OUTPUT"], "a"))
            break
        elif status in ("provisioning", "approved"):
            print("Provisioning in progress, will poll...")
            print(f"status={status}", file=open(os.environ["GITHUB_OUTPUT"], "a"))
            break
        elif "Out of host capacity" in error_msg:
            print(f"Out of host capacity (attempt {retry}/{max_retries}). Retrying in 60s...")
            time.sleep(60)
            continue
        else:
            print(f"Auto-fulfil failed or unexpected status: {status}")
            sys.exit(1)

if retry == max_retries:
    print("Max retries reached for capacity error")
    sys.exit(1)