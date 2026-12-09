"""
Vishwakarma Provider Agent

Agent that runs on provider's machine, registers as a compute resource,
polls for jobs, executes them, and returns results.

Endpoints (unified API):
- POST /api/provider/resources/register — register resource
- POST /api/provider/resources/heartbeat — heartbeat
- GET /api/provider/jobs/next — claim next job
- POST /api/provider/jobs/{id}/complete — complete job
- POST /api/provider/jobs/{id}/fail — fail job
"""

import asyncio
import json
import os
import sys
import time
from datetime import datetime
from typing import Optional

import aiohttp
import psutil

from .executor import execute_task


class Agent:
    """
    Vishwakarma provider agent that polls and executes jobs.
    """

    def __init__(self, config_path: str = "config.json"):
        self.config = self._load_config(config_path)
        self.resource_key: Optional[str] = None
        self.resource_id: Optional[str] = None
        self.running = False
        self.session: Optional[aiohttp.ClientSession] = None

    def _load_config(self, path: str) -> dict:
        """Load agent configuration."""
        if os.path.exists(path):
            with open(path) as f:
                return json.load(f)

        # Default config
        return {
            "api_url": os.getenv("VISHAKARMA_API_URL", "https://vishwakarma.vayalabs.in"),
            "email": os.getenv("VISHAKARMA_EMAIL", ""),
            "password": os.getenv("VISHAKARMA_PASSWORD", ""),
            "node_name": os.getenv("VISHAKARMA_NODE_NAME", "my-node"),
            "poll_interval": int(os.getenv("VISHAKARMA_POLL_INTERVAL", "5")),
            "heartbeat_interval": int(os.getenv("VISHAKARMA_HEARTBEAT_INTERVAL", "15"))
        }

    async def authenticate(self) -> bool:
        """Authenticate and get session cookie."""
        url = f"{self.config['api_url']}/api/auth/sign-in"
        payload = {
            "email": self.config["email"],
            "password": self.config["password"]
        }

        async with self.session.post(url, json=payload) as resp:
            if resp.status == 200:
                data = await resp.json()
                # Cookie is set automatically by aiohttp via CookieJar
                print("[Agent] Authenticated successfully")
                return True

            print(f"[Agent] Authentication failed: {resp.status}")
            return False

    async def register_resource(self) -> bool:
        """Register this machine as a compute resource."""
        cpu_cores = psutil.cpu_count()
        ram_mb = int(psutil.virtual_memory().total / (1024 * 1024))
        gpu_info = self._detect_gpu()

        specs = {
            "platform": sys.platform,
            "python_version": sys.version,
            "cpu_percent": psutil.cpu_percent(),
            "memory_percent": psutil.virtual_memory().percent,
            "gpu": gpu_info,
        }

        url = f"{self.config['api_url']}/api/provider/resources/register"
        headers = {}  # Cookie will be sent automatically
        payload = {
            "kind": "compute",
            "specs": specs,
            "displayName": self.config["node_name"]
        }

        async with self.session.post(url, json=payload, headers=headers) as resp:
            if resp.status == 200:
                data = await resp.json()
                self.resource_id = data["resource"]["id"]
                self.resource_key = data["key"]
                print(f"[Agent] Resource registered: {self.resource_id} (Key: {self.resource_key[:8]}...)")
                return True

            error_data = await resp.json()
            print(f"[Agent] Resource registration failed: {resp.status} - {error_data}")
            return False

    def _detect_gpu(self) -> dict:
        """Detect GPU hardware via nvidia-smi or pynvml."""
        try:
            import subprocess
            result = subprocess.run(
                ["nvidia-smi", "--query-gpu=index,name,memory.total", "--format=csv,noheader,nounits"],
                capture_output=True, text=True, timeout=5
            )
            if result.returncode == 0:
                lines = result.stdout.strip().split("\n")
                gpus = []
                total_memory = 0
                for line in lines:
                    parts = [p.strip() for p in line.split(",")]
                    if len(parts) >= 3:
                        gpus.append({"index": parts[0], "name": parts[1], "memory_mb": int(parts[2])})
                        total_memory += int(parts[2])
                return {"count": len(gpus), "memory_mb": total_memory, "type": gpus[0]["name"] if gpus else None}
        except Exception:
            pass
        try:
            import pynvml
            pynvml.nvmlInit()
            count = pynvml.nvmlDeviceGetCount()
            if count > 0:
                handle = pynvml.nvmlDeviceGetHandleByIndex(0)
                name = pynvml.nvmlDeviceGetName(handle)
                mem = pynvml.nvmlDeviceGetMemoryInfo(handle)
                return {"count": count, "memory_mb": mem.total // (1024 * 1024), "type": name}
        except Exception:
            pass
        return {"count": 0, "memory_mb": 0, "type": None}

    def _get_gpu_metrics(self) -> dict:
        """Get real-time GPU utilization metrics."""
        try:
            import subprocess
            result = subprocess.run(
                ["nvidia-smi", "--query-gpu=utilization.gpu,memory.used", "--format=csv,noheader,nounits"],
                capture_output=True, text=True, timeout=3
            )
            if result.returncode == 0:
                lines = result.stdout.strip().split("\n")
                if lines:
                    parts = [p.strip() for p in lines[0].split(",")]
                    return {
                        "gpu_percent": float(parts[0]) if len(parts) > 0 else None,
                        "gpu_memory_used_mb": int(parts[1]) if len(parts) > 1 else None,
                    }
        except Exception:
            pass
        return {"gpu_percent": None, "gpu_memory_used_mb": None}

    async def send_heartbeat(self, status: str = "idle") -> bool:
        """Send heartbeat to backend with system metrics."""
        if not self.resource_key:
            print("[Agent] No resource key, skipping heartbeat")
            return False

        url = f"{self.config['api_url']}/api/provider/resources/heartbeat"
        headers = {
            "X-Provider-Key": self.resource_key
        }

        gpu_metrics = self._get_gpu_metrics()

        metrics = {
            "cpuPct": psutil.cpu_percent(),
            "memPct": psutil.virtual_memory().percent,
            "metadata": {
                "status": status,
                "gpu_percent": gpu_metrics.get("gpu_percent"),
                "gpu_memory_used_mb": gpu_metrics.get("gpu_memory_used_mb"),
                "timestamp": datetime.utcnow().isoformat()
            }
        }

        try:
            async with self.session.post(url, json=metrics, headers=headers) as resp:
                return resp.status == 200
        except Exception as e:
            print(f"[Agent] Heartbeat failed: {e}")
            return False

    async def poll_jobs(self) -> Optional[dict]:
        """Poll for next available job."""
        if not self.resource_key:
            print("[Agent] No resource key, skipping job poll")
            return None

        url = f"{self.config['api_url']}/api/provider/jobs/next"
        headers = {
            "X-Provider-Key": self.resource_key
        }

        try:
            async with self.session.get(url, headers=headers) as resp:
                if resp.status == 200:
                    data = await resp.json()
                    if data.get("job"):
                        return data["job"]
                return None
        except Exception as e:
            print(f"[Agent] Job polling failed: {e}")
            return None

    async def complete_job(self, job_id: str, result: dict, execution_time: float) -> bool:
        """Mark job as completed."""
        url = f"{self.config['api_url']}/api/provider/jobs/{job_id}/complete"
        headers = {
            "X-Provider-Key": self.resource_key
        }
        payload = {
            "result": {
                **result,
                "execution_time": execution_time
            }
        }

        try:
            async with self.session.post(url, json=payload, headers=headers) as resp:
                return resp.status == 200
        except Exception as e:
            print(f"[Agent] Job completion failed: {e}")
            return False

    async def fail_job(self, job_id: str, error: str) -> bool:
        """Mark job as failed."""
        url = f"{self.config['api_url']}/api/provider/jobs/{job_id}/fail"
        headers = {
            "X-Provider-Key": self.resource_key
        }
        payload = {"error": error}

        try:
            async with self.session.post(url, json=payload) as resp:
                return resp.status == 200
        except Exception as e:
            print(f"[Agent] Job failure reporting failed: {e}")
            return False

    async def run(self):
        """Main agent loop."""
        self.running = True

        # Initialize session with cookie jar for auth
        cookie_jar = aiohttp.CookieJar()
        self.session = aiohttp.ClientSession(cookie_jar=cookie_jar)

        try:
            # Authenticate
            if not await self.authenticate():
                return

            # Register resource
            if not await self.register_resource():
                return

            print(f"[Agent] Agent running. Polling every {self.config['poll_interval']}s...")

            # Main loop
            heartbeat_counter = 0

            while self.running:
                try:
                    # Send heartbeat periodically
                    if heartbeat_counter >= self.config['heartbeat_interval']:
                        await self.send_heartbeat()
                        heartbeat_counter = 0

                    # Poll for jobs
                    job = await self.poll_jobs()

                    if job:
                        print(f"[Agent] Got job: {job['id']} ({job['kind']})")

                        # Update status to running
                        await self.send_heartbeat("busy")

                        # Execute job
                        start_time = time.time()
                        try:
                            result = await execute_task(job)
                            execution_time = time.time() - start_time

                            # Complete job
                            await self.complete_job(job['id'], result, execution_time)
                            print(f"[Agent] Job {job['id']} completed in {execution_time:.2f}s")

                        except Exception as e:
                            # Fail job
                            await self.fail_job(job['id'], str(e))
                            print(f"[Agent] Job {job['id']} failed: {e}")
                    else:
                        await self.send_heartbeat("idle")

                    heartbeat_counter += 1

                except Exception as e:
                    print(f"[Agent] Error in main loop: {e}")

                await asyncio.sleep(self.config['poll_interval'])

        finally:
            await self.session.close()

    def stop(self):
        """Stop the agent."""
        self.running = False


async def main():
    """Main entry point."""
    agent = Agent()

    try:
        await agent.run()
    except KeyboardInterrupt:
        print("\n[Agent] Shutting down...")
        agent.stop()


if __name__ == "__main__":
    asyncio.run(main())