# README sandbox walkthrough

On December 22, 2026, the walkthrough used a fresh Ubuntu 24.04.5 LTS x86_64 control-plane VM and disposable Ubuntu target VMs. The base image matched Canonical’s published SHA-256 checksum. The control plane cloned public `main` at `2979185a42435444055248939e1d4a05372363fb`. The server and CLI were built from that checkout. Its reported version was `26.12.3`. No release artifact was used for the sandbox feature.

## Installation and enrollment

- The documented Ubuntu packages installed on both systems. After a new login, the control-plane user ran Docker, Compose and the public hello-world image. The private bootstrap file had mode 0600.
- Compose built the server, pulled PostgreSQL with pgvector and reported both services healthy. The loopback health endpoint reported a connected database and pgvector enabled.
- Chromium signed in with the bootstrap password and changed it through Settings. The Docker-built CLI subsequently signed in with the changed password, using both the documented hidden terminal prompt and the automation stdin option. Its status reported an authenticated session and a connected database.
- The first target used two nested user-mode network hops with a forwarded SSH port. CLI validation exceeded its five-second request deadline. A subsequent attempt refused the differing host-key inventory. The trusted target console showed three host-key fingerprints and the saved pin contained two, both belonging to that target. The refusal and saved record were preserved.
- The successful enrollment used a fresh target with its own SSH keys on a direct private virtual Ethernet link. The operator copied the complete setup block printed by `host create` to that target. `host validate`, `host initialize`, `host check`, `host describe`, and `hosts` completed normally. The control-plane and target guests used separate disks and operating-system instances.

## Sandbox lifecycle

The documented create command set the description, label and maximum. The private key stayed on the server. The target account's public fingerprint matched the fingerprint reported by the client. After key replacement, sync installed the new public fingerprint and the account remained available.

An uninstall immediately after sync initially failed to remove the Linux account. The target’s systemd journal showed the sandbox user manager still shutting down after the SSH session. Retrying the same uninstall succeeded. An auxiliary post-delete check initially used an unsupported CLI shorthand. The documented `sandbox get` command confirmed that the entry was absent.

The complete sandbox sequence was then repeated. After the sandbox user's sessions ended, install, sync and uninstall all succeeded, and their operation IDs matched `clawctl sandbox logs`.

| Operation | Final successful run |
| --- | --- |
| Install | `sbop-9352644cac8db1f38e9a0a53` |
| Sync after key replacement | `sbop-ad7e18b3b3bf4b76015278ad` |
| Uninstall | `sbop-c697703f265ae01efe298489` |

The target had neither the sandbox user nor its home directory after uninstall. The server still held the sandbox record with zero hosts until the operator supplied its exact display name at the delete prompt. The final catalogue read confirmed its removal.

The relative README links resolved, all 20 Bash examples parsed, and the focused kernel sandbox and CLI Go package tests passed. The optional HTTPS, password recovery and forced host retirement sections were outside this fresh-install walkthrough.
