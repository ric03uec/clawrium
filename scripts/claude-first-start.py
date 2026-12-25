# What an operator does in a sandbox: starts `claude` with no options in a
# terminal, answers Claude Code's question about trusting the folder, and asks
# for one reply. Tests send this to the test host: `python3 -` as the sandbox
# user. It fails, printing the screen, when a step does not appear; a sign-in,
# theme or API-key question would stop it there.
import fcntl
import os
import pty
import re
import select
import signal
import struct
import sys
import termios
import time

ESCAPES = re.compile(r"\x1b\][^\x07]*\x07|\x1b\[[0-9;?<>=]*[a-zA-Z~]|\x1b.|\s")

os.chdir(os.environ["HOME"])
child, terminal = pty.fork()
if child == 0:
    os.environ["TERM"] = "xterm-256color"
    program = os.path.join(os.environ["HOME"], ".local/bin/claude")
    os.execv(program, [program])
fcntl.ioctl(terminal, termios.TIOCSWINSZ, struct.pack("HHHH", 40, 120, 0, 0))
output = b""


def read(seconds):
    global output
    if select.select([terminal], [], [], seconds)[0]:
        output += os.read(terminal, 65536)


def screen():
    # The screen is drawn by moving the cursor, so text is compared unspaced.
    return ESCAPES.sub("", output.decode(errors="replace"))


def wait_for(text):
    global output
    until = time.monotonic() + 60
    while text not in screen():
        if time.monotonic() > until:
            sys.exit("claude did not show %r; its screen: %s" % (text, screen()[-2000:]))
        read(0.2)
    output = b""


def press(keys):
    # The program reads a key at a time; let it draw between them.
    until = time.monotonic() + 1
    while time.monotonic() < until:
        read(0.1)
    os.write(terminal, keys)


try:
    wait_for("trustthisfolder")
    press(b"\x1b[B")
    press(b"\r")
    wait_for("APIUsageBilling")
    press(b"Reply with the single word ok.")
    press(b"\r")
    wait_for("\u25cfok")
finally:
    os.kill(child, signal.SIGKILL)
print("claude answered")
