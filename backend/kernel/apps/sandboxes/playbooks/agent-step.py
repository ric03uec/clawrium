# One step of putting a sandbox's agent on a host, executed as the sandbox user
# over its own SSH connection: `python3 - STEP AGENT`. The kernel prepends
# PAYLOAD (base64 JSON, which carries the credentials) and sends the whole
# program on stdin, so no secret is ever an argument. Output is one line per
# fact: "LOG text" for the operation log, "FAIL text" for why the step failed,
# "MODEL text" when the model was asked and did not answer.
import base64
import fcntl
import hashlib
import json
import os
import select
import shutil
import signal
import subprocess
import sys
import tarfile
import threading
import urllib.error
import urllib.request

REGISTRY = "https://registry.npmjs.org/@openai/codex/"
HOME = os.environ["HOME"]
DATA = os.path.join(HOME, ".local/share/clawrium")
VERSIONS = os.path.join(DATA, "codex")
MARKER = os.path.join(DATA, "codex-agent")
CODEX_HOME = os.path.join(HOME, ".codex")
AUTH = os.path.join(CODEX_HOME, "auth.json")
CONFIG = os.path.join(CODEX_HOME, "config.toml")
HELD = os.path.join(CODEX_HOME, "providers")
LINK = os.path.join(HOME, ".local/bin/codex")
MODEL_TIMEOUT = 90

child = None


class Failed(Exception):
    pass


class Unanswered(Exception):
    pass


def say(kind, text):
    print(kind, " ".join(str(text).split()), flush=True)


def abandon_when_disconnected():
    # Without a terminal nothing ends this program when the connection drops,
    # and a retry must not find the previous run still writing.
    poller = select.poll()
    poller.register(sys.stdout.fileno(), 0)
    poller.poll()
    if child is not None:
        try:
            os.killpg(child.pid, signal.SIGKILL)
        except OSError:
            pass
    os._exit(75)


def binary(version):
    return os.path.join(VERSIONS, version, "bin/codex")


def installed(version):
    try:
        out = subprocess.run([binary(version), "--version"], capture_output=True, text=True, timeout=30)
    except (OSError, subprocess.TimeoutExpired):
        return False
    return out.returncode == 0 and out.stdout.split()[-1:] == [version]


def remove(path):
    if os.path.isdir(path) and not os.path.islink(path):
        shutil.rmtree(path)
    elif os.path.lexists(path):
        os.unlink(path)


def forget():
    """Everything of the agent that was here, its credentials included."""
    for path in (CODEX_HOME, LINK, DATA):
        remove(path)


def prune(agent, _):
    if not os.path.lexists(MARKER):
        return
    with open(MARKER) as marker:
        previous = marker.read().strip()
    if agent is None or previous != agent["id"]:
        forget()
        say("LOG", "removed agent %s and its credentials, which are no longer in the sandbox" % previous)


def download(version, destination):
    platform = version + "-linux-x64"
    try:
        with urllib.request.urlopen(REGISTRY + platform, timeout=60) as reply:
            dist = json.load(reply)["dist"]
        algorithm, expected = dist["integrity"].split("-", 1)
        digest = hashlib.new(algorithm)
        with urllib.request.urlopen(dist["tarball"], timeout=60) as reply, open(destination, "wb") as target:
            for block in iter(lambda: reply.read(1 << 20), b""):
                digest.update(block)
                target.write(block)
    except urllib.error.HTTPError as error:
        if error.code == 404:
            raise Failed("codex %s was not found in the package registry" % version)
        raise Failed("the package registry answered %d" % error.code)
    except (OSError, ValueError, KeyError) as error:
        raise Failed("codex %s could not be downloaded: %s" % (version, getattr(error, "reason", error)))
    if base64.b64encode(digest.digest()).decode() != expected:
        raise Failed("the downloaded codex %s does not match its published checksum" % version)


def unpack(archive, destination):
    # The package holds vendor/<target>/...; only that tree is the program. The
    # voice libraries are not used by Clawrium and are left out.
    with tarfile.open(archive, "r:gz") as package:
        members = []
        for member in package:
            parts = member.name.split("/")
            if parts[:2] != ["package", "vendor"] or len(parts) < 4 or ".." in parts:
                continue
            if not (member.isfile() or member.isdir()) or parts[3:5] == ["codex-resources", "voice"]:
                continue
            member.name = "/".join(parts[3:])
            members.append(member)
        package.extractall(destination, members=members)


def install(agent, _):
    os.makedirs(VERSIONS, mode=0o700, exist_ok=True)
    # Written first: whatever a later step leaves behind is known to be ours.
    write(MARKER, (agent["id"] + "\n").encode())
    version = agent["version"]
    if installed(version):
        say("LOG", "codex %s is already installed" % version)
    else:
        say("LOG", "downloading codex %s" % version)
        partial = os.path.join(VERSIONS, ".partial")
        remove(partial)
        os.mkdir(partial, 0o700)
        archive = os.path.join(partial, "package.tgz")
        download(version, archive)
        unpack(archive, os.path.join(partial, "tree"))
        remove(os.path.join(VERSIONS, version))
        os.rename(os.path.join(partial, "tree"), os.path.join(VERSIONS, version))
        remove(partial)
        if not installed(version):
            raise Failed("codex %s does not run on this host" % version)
        say("LOG", "installed codex %s" % version)
    for name in os.listdir(VERSIONS):
        if name != version:
            remove(os.path.join(VERSIONS, name))
    os.makedirs(os.path.dirname(LINK), exist_ok=True)
    if not os.path.islink(LINK) or os.readlink(LINK) != binary(version):
        remove(LINK)
        os.symlink(binary(version), LINK)


def write(path, content):
    """Replace path only when it differs, readable by this user alone."""
    try:
        with open(path, "rb") as current:
            same = current.read() == content and not os.path.islink(path)
    except OSError:
        same = False
    if not same:
        partial = os.path.join(os.path.dirname(path), ".clawrium-partial")
        remove(partial)
        with open(partial, "xb") as target:
            target.write(content)
        os.replace(partial, path)
    os.chmod(path, 0o600)


def private_directory(path):
    if os.path.islink(path) or (os.path.lexists(path) and not os.path.isdir(path)):
        os.unlink(path)
    os.makedirs(path, mode=0o700, exist_ok=True)
    os.chmod(path, 0o700)


def credentials(agent, payload):
    private_directory(CODEX_HOME)
    held = {name + ".json": base64.b64decode(value) for name, value in (payload["held"] or {}).items()}
    for directory in (CODEX_HOME, HELD):
        remove(os.path.join(directory, ".clawrium-partial"))
    if held:
        private_directory(HELD)
        for name, content in held.items():
            write(os.path.join(HELD, name), content)
    if os.path.isdir(HELD):
        for name in os.listdir(HELD):
            if name not in held:
                remove(os.path.join(HELD, name))
        if not held:
            remove(HELD)
    if payload["auth"] is None:
        remove(AUTH)
        remove(CONFIG)
    else:
        write(AUTH, base64.b64decode(payload["auth"]))
        write(CONFIG, ("model = %s\n" % json.dumps(payload["model"])).encode())


def check(agent, payload):
    global child
    workspace = os.path.join(DATA, "check")
    private_directory(workspace)
    command = [binary(agent["version"]), "exec", "--skip-git-repo-check", "--ephemeral", "--color", "never",
               "--disable", "apps", "--disable", "plugins", "--disable", "enable_request_compression",
               "Reply with the single word ok."]
    environment = {"HOME": HOME, "PATH": "/usr/local/bin:/usr/bin:/bin", "CODEX_HOME": CODEX_HOME}
    child = subprocess.Popen(command, cwd=workspace, env=environment, stdin=subprocess.DEVNULL,
                             stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, start_new_session=True)
    try:
        _, errors = child.communicate(timeout=MODEL_TIMEOUT)
    except subprocess.TimeoutExpired:
        os.killpg(child.pid, signal.SIGKILL)
        child.communicate()
        raise Unanswered("the model did not answer within %d seconds" % MODEL_TIMEOUT)
    if child.returncode != 0:
        lines = errors.decode(errors="replace").splitlines()
        reasons = [line[len("ERROR:"):].strip() for line in lines if line.startswith("ERROR:")]
        raise Unanswered(reasons[-1][:600] if reasons else "codex exited with status %d" % child.returncode)


def main():
    step, _ = sys.argv[1], sys.argv[2]
    payload = json.loads(base64.b64decode(PAYLOAD))  # noqa: F821 - prepended by the kernel
    os.umask(0o077)
    threading.Thread(target=abandon_when_disconnected, daemon=True).start()
    lock = os.open(HOME, os.O_RDONLY)
    fcntl.flock(lock, fcntl.LOCK_EX)
    try:
        {"prune": prune, "install": install, "credentials": credentials, "check": check}[step](payload["agent"], payload)
    except Unanswered as failure:
        say("MODEL", failure)
        sys.exit(1)
    except Failed as failure:
        say("FAIL", failure)
        sys.exit(1)
    except OSError as error:
        say("FAIL", "%s: %s" % (error.strerror or error, error.filename or ""))
        sys.exit(1)


main()
