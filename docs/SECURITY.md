# Security Policy — Vishwakarma

## Supported Versions
Only the latest deployed version of Vishwakarma receives security updates.

## Reporting a Vulnerability
We take security seriously. If you discover a security vulnerability, please report it privately:

**Email:** hello@vayalabs.in

**Do not** file a public GitHub issue or discuss the vulnerability in public forums.

### What to include:
- Description of the vulnerability
- Steps to reproduce
- Affected versions
- Any potential impact

### Response timeline:
- **24 hours:** Acknowledgment of receipt
- **7 days:** Initial assessment and remediation plan
- **30 days:** Fix deployed (or rationale for extended timeline)

## Security Practices
- All traffic encrypted with TLS 1.3
- Worker-native authentication (`pages/auth.mjs`, email/password) — Better-Auth was retired 2026-12-01
- Sessions are HS256 JWTs in an `HttpOnly`, `Secure`, `__Host-` cookie, signed with the `JWT_SECRET` Pages secret. No secret is in the repo, and no secret is in the browser
- A session lives only while its row lives: sign-out and a password reset revoke it, and the row carries the expiry
- Passwords are PBKDF2-SHA256 (100k iterations) in `clients.password_hash`; the hash never leaves the database
- A failed auth write answers 500 — never 200 with a session that does not exist
- Row-Level Security (RLS) enforces data isolation: the `vishwakarma` schema is default-deny, service-role only
- Rate limiting on the auth credential routes (per IP) and on API endpoints
- Regular dependency updates
- Content Security Policy headers enforced
- No hardcoded secrets in client-side code

## Bug Bounty
We do not currently offer a bug bounty program.
