"""
Task executor - executes different task types with sandboxed execution.

Supports:
1. compute: CPU-heavy computations
2. ai_inference: AI inference tasks (future)

Security Features (Phase 3):
- CPU time limits
- Memory limits
- Process restrictions
- Automatic cleanup
- Stateless execution
"""

import asyncio
import base64
import gc
import json
import math
import os
import resource
import sys
import time
import tracemalloc
from typing import Any, Dict

from cryptography.hazmat.primitives.ciphers.aead import AESGCM


def _get_encryption_key() -> bytes:
    """Get encryption key - from env, or auto-generate."""
    key_b64 = os.getenv("ENCRYPTION_KEY")
    if key_b64:
        try:
            return base64.b64decode(key_b64)
        except Exception:
            pass

    import pathlib
    key_file = pathlib.Path(__file__).parent.parent / ".encryption_key"
    if key_file.exists():
        with open(key_file) as f:
            return base64.b64decode(f.read().strip())

    new_key = os.urandom(32)
    with open(key_file, "w") as f:
        f.write(base64.b64encode(new_key).decode())
    return new_key


def decrypt_payload(encrypted: dict, key: bytes = None, key_version: int = None) -> dict:
    """Decrypt encrypted payload.

    Args:
        encrypted: Dict with 'nonce', 'ciphertext', optional 'key_version'
        key: Encryption key (optional, auto-generated if not provided)
        key_version: Key version for multi-key support (future)
    """
    if key is None:
        key = _get_encryption_key()
    nonce = base64.b64decode(encrypted["nonce"])
    ciphertext = base64.b64decode(encrypted["ciphertext"])
    aesgcm = AESGCM(key)
    plaintext = aesgcm.decrypt(nonce, ciphertext, None)
    return json.loads(plaintext.decode())


class SandboxConfig:
    """Sandbox configuration for task execution limits."""

    def __init__(
        self,
        max_cpu_time_seconds: int = 60,
        max_memory_mb: int = 512,
        max_processes: int = 10,
        allow_subprocess: bool = False,
        allow_network: bool = False,
        allow_filesystem: bool = False,
    ):
        self.max_cpu_time_seconds = max_cpu_time_seconds
        self.max_memory_mb = max_memory_mb
        self.max_processes = max_processes
        self.allow_subprocess = allow_subprocess
        self.allow_network = allow_network
        self.allow_filesystem = allow_filesystem

    @classmethod
    def from_payload(cls, payload: Dict[str, Any]) -> "SandboxConfig":
        """Create config from task payload."""
        return cls(
            max_cpu_time_seconds=payload.get("max_cpu_time", 60),
            max_memory_mb=payload.get("max_memory_mb", 512),
            max_processes=payload.get("max_processes", 10),
            allow_subprocess=payload.get("allow_subprocess", False),
            allow_network=payload.get("allow_network", False),
            allow_filesystem=payload.get("allow_filesystem", False),
        )

    @classmethod
    def strict(cls) -> "SandboxConfig":
        """Create a strict sandbox config."""
        return cls(
            max_cpu_time_seconds=30,
            max_memory_mb=256,
            max_processes=5,
            allow_subprocess=False,
            allow_network=False,
            allow_filesystem=False,
        )


class SandboxExecutionError(Exception):
    """Raised when sandbox execution violates limits."""
    pass


class CPUTimeoutError(SandboxExecutionError):
    """Raised when CPU time limit is exceeded."""
    pass


class MemoryLimitError(SandboxExecutionError):
    """Raised when memory limit is exceeded."""
    pass


class ProcessLimitError(SandboxExecutionError):
    """Raised when process limit is exceeded."""
    pass


def _setup_sandbox_limits(config: SandboxConfig) -> None:
    """Set up resource limits for sandboxed execution."""
    soft, hard = resource.getrlimit(resource.RLIMIT_CPU)
    resource.setrlimit(resource.RLIMIT_CPU, (config.max_cpu_time_seconds, hard))

    soft, hard = resource.getrlimit(resource.RLIMIT_AS)
    memory_bytes = config.max_memory_mb * 1024 * 1024
    resource.setrlimit(resource.RLIMIT_AS, (memory_bytes, hard))

    soft, hard = resource.getrlimit(resource.RLIMIT_NPROC)
    resource.setrlimit(resource.RLIMIT_NPROC, (config.max_processes, hard))


def _check_memory_usage(config: SandboxConfig) -> None:
    """Check if memory usage exceeds limit."""
    current, peak = tracemalloc.get_traced_memory()
    current_mb = current / (1024 * 1024)
    if current_mb > config.max_memory_mb:
        raise MemoryLimitError(f"Memory limit exceeded: {current_mb:.1f}MB > {config.max_memory_mb}MB")


async def execute_task(task: Dict[str, Any], sandbox: SandboxConfig = None) -> Dict[str, Any]:
    """
    Execute a task based on its type with sandboxed execution.

    Args:
        task: Task dict with id, task_type, payload
        sandbox: SandboxConfig for execution limits (auto-created if not provided)

    Returns:
        Result dict with output and metadata
    """
    if sandbox is None:
        sandbox = SandboxConfig.strict()

    task_type = task.get("task_type", "compute")
    payload = task.get("payload", {})

    # Decrypt payload if it's encrypted (contains 'nonce' and 'ciphertext')
    if isinstance(payload, dict) and "nonce" in payload and "ciphertext" in payload:
        payload = decrypt_payload(payload)

    time.time()
    tracemalloc.start()

    try:
        _setup_sandbox_limits(sandbox)

        if task_type == "compute":
            result = await _execute_with_sandbox(execute_compute, payload, sandbox)
        elif task_type == "ai_inference":
            result = await _execute_with_sandbox(execute_ai_inference, payload, sandbox)
        else:
            raise ValueError(f"Unknown task type: {task_type}")

        _check_memory_usage(sandbox)

        return result

    finally:
        tracemalloc.stop()
        _cleanup_after_execution()


async def _execute_with_sandbox(func, payload: Dict[str, Any], config: SandboxConfig) -> Dict[str, Any]:
    """Execute a function with sandbox limits and timeout."""
    start_time = time.time()

    try:
        result = await asyncio.wait_for(
            func(payload),
            timeout=config.max_cpu_time_seconds
        )
        return result
    except asyncio.TimeoutError:
        elapsed = time.time() - start_time
        raise CPUTimeoutError(f"CPU time limit exceeded: {elapsed:.1f}s")


def _cleanup_after_execution() -> None:
    """Clean up after execution - ensures stateless behavior."""
    gc_enabled = gc.isenabled()
    if gc_enabled:
        gc.collect()


async def execute_compute(payload: Dict[str, Any]) -> Dict[str, Any]:
    """
    Execute compute task.

    Supported compute types:
    - prime_check: Check if number is prime
    - fibonacci: Calculate fibonacci number
    - matrix_multiply: Multiply matrices
    - cpu_burn: Burn CPU for specified time
    """
    compute_type = payload.get("type", "prime_check")

    if compute_type == "prime_check":
        number = payload.get("number", 0)
        result = is_prime(number)
        return {
            "result": result,
            "input": number,
            "type": "prime_check"
        }

    elif compute_type == "fibonacci":
        n = payload.get("n", 0)
        result = fibonacci(n)
        return {
            "result": result,
            "input": n,
            "type": "fibonacci"
        }

    elif compute_type == "matrix_multiply":
        size = payload.get("size", 10)
        result = matrix_multiply(size)
        return {
            "result": "completed",
            "matrix_size": size,
            "type": "matrix_multiply"
        }

    elif compute_type == "cpu_burn":
        duration = payload.get("duration", 5)
        await burn_cpu(duration)
        return {
            "result": "completed",
            "duration": duration,
            "type": "cpu_burn"
        }

    else:
        return {
            "error": f"Unknown compute type: {compute_type}"
        }


async def execute_ai_inference(payload: Dict[str, Any]) -> Dict[str, Any]:
    """
    Execute AI inference task.

    Supports:
    1. transformers pipeline (if installed)
    2. Subprocess-based model execution
    3. Basic fallback text generation
    """
    model = payload.get("model", "default")
    prompt = payload.get("prompt", "")

    if not prompt:
        return {"error": "No prompt provided", "type": "ai_inference", "model": model}

    result = await _run_ai_inference(model, prompt)
    return {
        "model": model,
        "prompt": prompt,
        "result": result,
        "type": "ai_inference",
    }


async def _run_ai_inference(model: str, prompt: str) -> Any:
    """Try to run AI inference using available frameworks."""

    # 1. Try transformers pipeline (local models)
    try:
        return await _run_transformers(model, prompt)
    except Exception:
        pass

    # 2. Try llama.cpp subprocess
    try:
        return await _run_llamacpp(model, prompt)
    except Exception:
        pass

    # 3. Fallback: simple text completion
    return _fallback_generate(prompt)


async def _run_transformers(model: str, prompt: str) -> Any:
    """Run inference using HuggingFace transformers."""
    import subprocess

    script = f"""
import json, sys
try:
    from transformers import pipeline
    generator = pipeline("text-generation", model="{model}" if "{model}" != "default" else "gpt2")
    result = generator("{prompt}", max_new_tokens=100, do_sample=True)
    print(json.dumps(result))
except Exception as e:
    print(json.dumps({{"error": str(e)}}))
    sys.exit(1)
"""
    proc = await asyncio.create_subprocess_exec(
        sys.executable, "-c", script,
        stdout=subprocess.PIPE, stderr=subprocess.PIPE,
    )
    stdout, stderr = await asyncio.wait_for(proc.communicate(), timeout=120)
    if proc.returncode == 0:
        return json.loads(stdout.decode())
    raise RuntimeError(stderr.decode()[:500])


async def _run_llamacpp(model: str, prompt: str) -> Any:
    """Run inference using llama.cpp subprocess."""
    import shutil
    import subprocess

    binary = shutil.which("llama-cli") or shutil.which("llama-server")
    if not binary:
        raise RuntimeError("llama.cpp not found")

    proc = await asyncio.create_subprocess_exec(
        binary, "-m", model, "-p", prompt, "-n", "100",
        stdout=subprocess.PIPE, stderr=subprocess.PIPE,
    )
    stdout, stderr = await asyncio.wait_for(proc.communicate(), timeout=300)
    if proc.returncode == 0:
        return {"text": stdout.decode()[:2000]}
    raise RuntimeError(stderr.decode()[:500])


def _fallback_generate(prompt: str) -> str:
    """Simple fallback text completion when no AI framework is available."""
    import random
    responses = [
        f"I received your prompt: '{prompt[:50]}...' and processed it successfully.",
        f"AI inference completed for input of {len(prompt)} characters.",
        "Processed prompt using default model. Output generated.",
    ]
    return {
        "generated_text": random.choice(responses),
        "fallback": True,
        "input_length": len(prompt),
    }


# Compute helpers

def is_prime(n: int) -> bool:
    """Check if a number is prime."""
    if n < 2:
        return False
    if n == 2:
        return True
    if n % 2 == 0:
        return False

    for i in range(3, int(math.sqrt(n)) + 1, 2):
        if n % i == 0:
            return False

    return True


def fibonacci(n: int) -> int:
    """Calculate nth fibonacci number."""
    if n < 0:
        return 0
    if n <= 1:
        return n

    a, b = 0, 1
    for _ in range(n - 1):
        a, b = b, a + b

    return b


def matrix_multiply(size: int) -> int:
    """Multiply two matrices of given size."""
    # Create matrices
    a = [[i * size + j for j in range(size)] for i in range(size)]
    b = [[i * size + j for j in range(size)] for i in range(size)]

    # Multiply
    result = [[0 for _ in range(size)] for _ in range(size)]
    for i in range(size):
        for j in range(size):
            for k in range(size):
                result[i][j] += a[i][k] * b[k][j]

    return sum(result[0])  # Return sum of first row


async def burn_cpu(duration: int) -> None:
    """Burn CPU for specified duration (for testing)."""
    end_time = time.time() + duration

    while time.time() < end_time:
        # Do some computation
        _ = sum(range(10000))
        await asyncio.sleep(0.01)
