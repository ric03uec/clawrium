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
import shlex
import shutil
import signal
import subprocess
import sys
import tarfile
import threading
import time
import urllib.error
import urllib.request

HOME = os.environ["HOME"]
DATA = os.path.join(HOME, ".local/share/clawrium")
MODEL_TIMEOUT = 90
PROMPT = "Reply with the single word ok."
PATH = "/usr/local/bin:/usr/bin:/bin"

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


def remove(path):
    if os.path.isdir(path) and not os.path.islink(path):
        shutil.rmtree(path)
    elif os.path.lexists(path):
        os.unlink(path)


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


def fetch(address, destination, digest, missing, what):
    """Download address into destination, feeding digest."""
    try:
        with urllib.request.urlopen(address, timeout=60) as reply, open(destination, "wb") as target:
            for block in iter(lambda: reply.read(1 << 20), b""):
                digest.update(block)
                target.write(block)
    except urllib.error.HTTPError as error:
        if error.code == 404:
            raise Failed(missing)
        raise Failed("the package registry answered %d" % error.code)
    except (OSError, ValueError) as error:
        raise Failed("%s could not be downloaded: %s" % (what, getattr(error, "reason", error)))


def unpack(archive, destination, keep):
    # keep returns the path a member is written to, or None to leave it out.
    with tarfile.open(archive, "r:gz") as package:
        members = []
        for member in package:
            parts = member.name.split("/")
            if ".." in parts or not (member.isfile() or member.isdir()):
                continue
            name = keep(parts)
            if name:
                member.name = name
                members.append(member)
        package.extractall(destination, members=members)


class Agent:
    """What one agent type puts in the sandbox user's home. A subclass names its
    program and says how it is downloaded, configured and asked."""

    program = ""  # the command, and the name of its versions directory
    executable = ""  # inside a version's directory
    held_suffix = ".json"  # of each credential kept beside the one in use

    def __init__(self):
        self.versions = os.path.join(DATA, self.program)
        self.marker = os.path.join(DATA, self.program + "-agent")
        self.link = os.path.join(HOME, ".local/bin", self.program)

    def binary(self, version):
        return os.path.join(self.versions, version, self.executable)

    def installed(self, version):
        try:
            out = subprocess.run([self.binary(version), "--version"], capture_output=True, text=True,
                                 timeout=60, env=self.environment())
        except (OSError, subprocess.TimeoutExpired):
            return False
        return out.returncode == 0 and self.reported(out.stdout.split()) == version

    def reported(self, words):
        """The version in the words `--version` printed."""
        return words[-1] if words else ""

    def environment(self):
        return {"HOME": HOME, "PATH": PATH}

    def forget(self):
        """Everything of the agent that was here, its credentials included."""
        for path in (self.home, self.link, self.versions, self.marker):
            remove(path)

    def install(self, agent):
        os.makedirs(self.versions, mode=0o700, exist_ok=True)
        # Written first: whatever a later step leaves behind is known to be ours.
        write(self.marker, (agent["id"] + "\n").encode())
        version = agent["version"]
        named = "%s %s" % (self.program, version)
        if self.installed(version):
            say("LOG", "%s is already installed" % named)
        else:
            say("LOG", "downloading %s" % named)
            partial = os.path.join(self.versions, ".partial")
            remove(partial)
            os.mkdir(partial, 0o700)
            tree = os.path.join(partial, "tree")
            self.download(version, os.path.join(partial, "package.tgz"), tree)
            remove(os.path.join(self.versions, version))
            os.rename(tree, os.path.join(self.versions, version))
            remove(partial)
            if not self.installed(version):
                raise Failed("%s does not run on this host" % named)
            say("LOG", "installed %s" % named)
        for name in os.listdir(self.versions):
            if name != version:
                remove(os.path.join(self.versions, name))
        os.makedirs(os.path.dirname(self.link), exist_ok=True)
        if not os.path.islink(self.link) or os.readlink(self.link) != self.binary(version):
            remove(self.link)
            os.symlink(self.binary(version), self.link)

    def credentials(self, agent, payload):
        """The default provider's credential in the program's own file, every
        other one beside it, and nothing else."""
        private_directory(self.home)
        private_directory(os.path.dirname(self.auth))
        held_in = os.path.join(os.path.dirname(self.auth), "providers")
        held = {name + self.held_suffix: base64.b64decode(value) for name, value in (payload["held"] or {}).items()}
        for directory in (os.path.dirname(self.auth), held_in):
            remove(os.path.join(directory, ".clawrium-partial"))
        if held:
            private_directory(held_in)
            for name, content in held.items():
                write(os.path.join(held_in, name), content)
        if os.path.isdir(held_in):
            for name in os.listdir(held_in):
                if name not in held:
                    remove(os.path.join(held_in, name))
            if not held:
                remove(held_in)
        if payload["auth"] is None:
            for path in (self.auth,) + self.configuration:
                remove(path)
        else:
            write(self.auth, base64.b64decode(payload["auth"]))
            self.configure(agent, payload)

    def ask(self, command, extra=None):
        """Run the program once; returns its exit status, its error output's
        lines and its output."""
        global child
        workspace = os.path.join(DATA, "check")
        private_directory(workspace)
        child = subprocess.Popen(command, cwd=workspace, env=dict(self.environment(), **(extra or {})),
                                 stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE, start_new_session=True)
        try:
            output, errors = child.communicate(timeout=MODEL_TIMEOUT)
        except subprocess.TimeoutExpired:
            os.killpg(child.pid, signal.SIGKILL)
            child.communicate()
            raise Unanswered("the model did not answer within %d seconds" % MODEL_TIMEOUT)
        return child.returncode, errors.decode(errors="replace").splitlines(), output.decode(errors="replace")


class Codex(Agent):
    program = "codex"
    executable = "bin/codex"
    registry = "https://registry.npmjs.org/@openai/codex/"

    def __init__(self):
        super().__init__()
        self.home = os.path.join(HOME, ".codex")
        self.auth = os.path.join(self.home, "auth.json")
        self.config = os.path.join(self.home, "config.toml")
        self.configuration = (self.config,)

    def environment(self):
        return {"HOME": HOME, "PATH": PATH, "CODEX_HOME": self.home}

    def download(self, version, archive, tree):
        missing = "codex %s was not found in the package registry" % version
        try:
            with urllib.request.urlopen(self.registry + version + "-linux-x64", timeout=60) as reply:
                dist = json.load(reply)["dist"]
            algorithm, expected = dist["integrity"].split("-", 1)
            tarball, digest = dist["tarball"], hashlib.new(algorithm)
        except urllib.error.HTTPError as error:
            if error.code == 404:
                raise Failed(missing)
            raise Failed("the package registry answered %d" % error.code)
        except (OSError, ValueError, KeyError) as error:
            raise Failed("codex %s could not be downloaded: %s" % (version, getattr(error, "reason", error)))
        fetch(tarball, archive, digest, missing, "codex " + version)
        if base64.b64encode(digest.digest()).decode() != expected:
            raise Failed("the downloaded codex %s does not match its published checksum" % version)
        # The package holds vendor/<target>/...; only that tree is the program.
        # The voice libraries are not used by Clawrium and are left out.
        unpack(archive, tree, lambda parts: "/".join(parts[3:])
               if parts[:2] == ["package", "vendor"] and len(parts) >= 4 and parts[3:5] != ["codex-resources", "voice"]
               else None)

    def configure(self, agent, payload):
        write(self.config, ("model = %s\n" % json.dumps(payload["model"])).encode())

    def check(self, agent, payload):
        status, lines, _ = self.ask([self.binary(agent["version"]), "exec", "--skip-git-repo-check", "--ephemeral",
                                  "--color", "never", "--disable", "apps", "--disable", "plugins",
                                  "--disable", "enable_request_compression", PROMPT])
        if status != 0:
            reasons = [line[len("ERROR:"):].strip() for line in lines if line.startswith("ERROR:")]
            raise Unanswered(reasons[-1][:600] if reasons else "codex exited with status %d" % status)


class Pi(Agent):
    # Pi's standalone Linux build, from the releases of earendil-works/pi.
    program = "pi"
    executable = "pi"
    releases = "https://github.com/earendil-works/pi/releases/download/v%s/"
    archive_name = "pi-linux-x64.tar.gz"
    # Any value makes Pi list a service's models; none of these is a credential.
    listing_keys = {"openai": "OPENAI_API_KEY", "anthropic": "ANTHROPIC_API_KEY", "openrouter": "OPENROUTER_API_KEY"}

    def __init__(self):
        super().__init__()
        self.home = os.path.join(HOME, ".pi")
        self.agent_dir = os.path.join(self.home, "agent")
        self.auth = os.path.join(self.agent_dir, "auth.json")
        self.settings = os.path.join(self.agent_dir, "settings.json")
        self.models = os.path.join(self.agent_dir, "models.json")
        self.configuration = (self.settings, self.models)

    def environment(self):
        # PI_OFFLINE stops Pi's own update and catalogue requests, not the model
        # request. Pi carries its own certificate list; also trust the host's.
        environment = {"HOME": HOME, "PATH": PATH, "PI_OFFLINE": "1"}
        if os.path.exists("/etc/ssl/certs/ca-certificates.crt"):
            environment["NODE_EXTRA_CA_CERTS"] = "/etc/ssl/certs/ca-certificates.crt"
        return environment

    def download(self, version, archive, tree):
        missing = "pi %s was not found among its published releases" % version
        sums = archive + ".sums"
        fetch(self.releases % version + "SHA256SUMS", sums, hashlib.sha256(), missing, "pi " + version)
        with open(sums, errors="replace") as listed:
            expected = [fields[0] for fields in map(str.split, listed) if fields[1:] == [self.archive_name]]
        if not expected:
            raise Failed("pi %s has no published checksum for this platform" % version)
        digest = hashlib.sha256()
        fetch(self.releases % version + self.archive_name, archive, digest, missing, "pi " + version)
        if digest.hexdigest() != expected[0]:
            raise Failed("the downloaded pi %s does not match its published checksum" % version)
        unpack(archive, tree, lambda parts: "/".join(parts[1:]) if parts[0] == "pi" else None)

    def listed(self, version, provider, model):
        """Whether Pi's own catalogue has the model, asked in an empty
        directory so that no credential is read."""
        empty = os.path.join(DATA, "pi-catalogue")
        remove(empty)
        private_directory(empty)
        environment = dict(self.environment(), PI_CODING_AGENT_DIR=empty)
        environment[self.listing_keys[provider]] = "none"
        try:
            out = subprocess.run([self.binary(version), "--list-models"], capture_output=True, text=True,
                                 timeout=60, env=environment, cwd=empty, stdin=subprocess.DEVNULL)
        except subprocess.TimeoutExpired:
            raise Failed("pi did not list its models in time")
        finally:
            remove(empty)
        if out.returncode != 0:
            raise Failed("pi could not list its models: it exited with status %d" % out.returncode)
        return any(line.split()[:2] == [provider, model] for line in out.stdout.splitlines())

    def configure(self, agent, payload):
        provider, model = payload["provider"], payload["model"]
        write(self.settings, (json.dumps({"defaultProvider": provider, "defaultModel": model}) + "\n").encode())
        # A model newer than the pinned Pi is added to it, or Pi would use another.
        if self.listed(agent["version"], provider, model):
            remove(self.models)
        else:
            added = {"providers": {provider: {"models": [{"id": model}]}}}
            write(self.models, (json.dumps(added) + "\n").encode())

    def check(self, agent, payload):
        status, lines, _ = self.ask([self.binary(agent["version"]), "--print", "--no-session", "--no-tools",
                                  "--no-extensions", "--no-skills", "--no-prompt-templates",
                                  "--no-context-files", "--no-themes", "--no-approve",
                                  "--provider", payload["provider"], "--model", payload["model"], PROMPT])
        if status != 0:
            reason = " ".join(line.strip() for line in lines if line.strip() and not line.startswith("Warning:"))
            raise Unanswered(reason[:600] or "pi exited with status %d" % status)


class ClaudeCode(Agent):
    # Anthropic's native Linux build, from the releases its installer
    # (https://claude.ai/install.sh) downloads. Settings are those of
    # https://code.claude.com/docs/en/env-vars and .../settings-reference.
    program = "claude"
    executable = "claude"
    held_suffix = ".key"
    releases = "https://downloads.claude.ai/claude-code-releases/%s/"
    platform = "linux-x64"
    # Claude Code takes these from its settings file, so they hold however the
    # operator starts it: no update, telemetry, error report, feedback or other
    # request that is not to the model.
    quiet = {
        "DISABLE_UPDATES": "1",
        "DISABLE_AUTOUPDATER": "1",
        "DISABLE_TELEMETRY": "1",
        "DISABLE_ERROR_REPORTING": "1",
        "DISABLE_FEEDBACK_COMMAND": "1",
        "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC": "1",
        "CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY": "1",
        "CLAUDE_CODE_DISABLE_OFFICIAL_MARKETPLACE_AUTOINSTALL": "1",
        # A session title is a model request of its own.
        "CLAUDE_CODE_DISABLE_TERMINAL_TITLE": "1",
        # The program is kept where Clawrium keeps agents, not by its installer.
        "DISABLE_INSTALLATION_CHECKS": "1",
    }

    def __init__(self):
        super().__init__()
        self.home = os.path.join(HOME, ".claude")
        self.auth = os.path.join(self.home, "clawrium", "api-key")
        self.settings = os.path.join(self.home, "settings.json")
        self.state = os.path.join(HOME, ".claude.json")
        self.configuration = (self.settings,)

    def reported(self, words):
        # "2.1.0 (Claude Code)"
        return words[0] if words[1:] == ["(Claude", "Code)"] else ""

    def stop(self):
        """End this account's Claude Code, which would otherwise write its
        files again after they are removed."""
        programs = os.path.realpath(self.versions) + os.sep
        until = time.monotonic() + 10
        while True:
            running = False
            for pid in filter(str.isdigit, os.listdir("/proc")):
                try:  # another account's program cannot be read
                    if os.readlink("/proc/%s/exe" % pid).startswith(programs):
                        running = True
                        os.kill(int(pid), signal.SIGKILL)
                except OSError:
                    pass
            if not running:
                return
            if time.monotonic() > until:
                raise Failed("claude is still running and could not be stopped")
            time.sleep(0.1)

    def forget(self):
        self.stop()
        super().forget()
        for path in (self.state, os.path.join(HOME, ".cache/claude-cli-nodejs")):
            remove(path)
        # Killed while writing its state, it leaves the lock and the new copy.
        state = os.path.basename(self.state)
        for name in os.listdir(HOME):
            if name == state + ".lock" or name.startswith(state + ".tmp."):
                path = os.path.join(HOME, name)
                if os.lstat(path).st_uid == os.getuid():
                    remove(path)
        # What it leaves in /tmp; the second directory may be another account's.
        remove("/tmp/claude-%d" % os.getuid())
        sockets = "/tmp/cc-socks"
        try:
            if os.lstat(sockets).st_uid == os.getuid():
                remove(sockets)
        except FileNotFoundError:
            pass

    def download(self, version, archive, tree):
        missing = "claude %s was not found among its published releases" % version
        manifest = archive + ".manifest"
        fetch(self.releases % version + "manifest.json", manifest, hashlib.sha256(), missing, "claude " + version)
        try:
            with open(manifest, "rb") as listed:
                expected = json.load(listed)["platforms"][self.platform]["checksum"]
        except (ValueError, KeyError, TypeError):
            raise Failed("claude %s has no published checksum for this platform" % version)
        # The release is the program itself, not an archive of it.
        os.mkdir(tree, 0o700)
        program = os.path.join(tree, self.executable)
        digest = hashlib.sha256()
        fetch(self.releases % version + self.platform + "/claude", program, digest, missing, "claude " + version)
        if digest.hexdigest() != expected:
            raise Failed("the downloaded claude %s does not match its published checksum" % version)
        os.chmod(program, 0o700)

    def configure(self, agent, payload):
        model = payload["model"]
        settings = {
            # The key stays in its own file; Claude Code reads it through this.
            "apiKeyHelper": "cat " + shlex.quote(self.auth),
            "model": model,
            # Background work also goes to the provider's default model.
            "env": dict(self.quiet, ANTHROPIC_DEFAULT_HAIKU_MODEL=model),
            "skipWebFetchPreflight": True,
            "disableDeepLinkRegistration": "disable",
        }
        write(self.settings, (json.dumps(settings, indent=2) + "\n").encode())
        # Without this a first start asks for a theme and a sign-in. The rest of
        # the file is Claude Code's own.
        try:
            with open(self.state, "rb") as current:
                state = json.load(current)
        except (OSError, ValueError):
            state = {}
        if not isinstance(state, dict):
            state = {}
        if state.get("hasCompletedOnboarding") is not True:
            state["hasCompletedOnboarding"] = True
            write(self.state, (json.dumps(state) + "\n").encode())

    def check(self, agent, payload):
        # One attempt: a model that does not answer is reported, not retried.
        status, lines, output = self.ask([self.binary(agent["version"]), "--print", "--no-session-persistence",
                                          "--tools=", "--strict-mcp-config", "--setting-sources", "user",
                                          "--output-format", "json", PROMPT], {"CLAUDE_CODE_MAX_RETRIES": "0"})
        try:
            reply = json.loads(output)
            failed, reason = bool(reply["is_error"]), str(reply.get("result") or "")
            code = str(reply.get("api_error_status") or "")
            if code and code not in reason:
                reason += " (HTTP %s)" % code
        except (ValueError, KeyError, TypeError, AttributeError):
            failed, reason = True, ""
        if status != 0 or failed:
            raise Unanswered(reason[:600] or "claude exited with status %d" % status)


# One entry per agent type Clawrium deploys, by the type's name.
KINDS = {"codex": Codex(), "pi": Pi(), "claude-code": ClaudeCode()}


def prune(payload):
    kept = {agent["type"]: agent["id"] for agent in payload["kept"] or []}
    removed = False
    for name, kind in KINDS.items():
        if not os.path.lexists(kind.marker):
            continue
        with open(kind.marker) as marker:
            previous = marker.read().strip()
        if kept.get(name) != previous:
            kind.forget()
            removed = True
            say("LOG", "removed agent %s and its credentials, which are no longer in the sandbox" % previous)
    if removed and not any(os.path.lexists(kind.marker) for kind in KINDS.values()):
        remove(DATA)


def run(step, payload):
    if step == "prune":
        prune(payload)
        return
    agent = payload["agent"]
    kind = KINDS[agent["type"]]
    if step == "install":
        kind.install(agent)
    elif step == "credentials":
        kind.credentials(agent, payload)
    elif step == "check":
        kind.check(agent, payload)


def main():
    step, _ = sys.argv[1], sys.argv[2]
    payload = json.loads(base64.b64decode(PAYLOAD))  # noqa: F821 - prepended by the kernel
    os.umask(0o077)
    threading.Thread(target=abandon_when_disconnected, daemon=True).start()
    lock = os.open(HOME, os.O_RDONLY)
    fcntl.flock(lock, fcntl.LOCK_EX)
    try:
        run(step, payload)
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
