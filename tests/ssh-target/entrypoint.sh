#!/bin/sh
set -eu

: "${CLAWRIUM_TEST_SSH_AUTHORIZED_KEY:?an ephemeral public key is required}"
if test -n "${CLAWRIUM_TEST_MACHINE_ID:-}"; then
  printf '%s\n' "$CLAWRIUM_TEST_MACHINE_ID" > /etc/machine-id
fi
if test -n "${CLAWRIUM_TEST_HOST_PLATFORM:-}"; then
  printf '%s\n' "$CLAWRIUM_TEST_HOST_PLATFORM" > /etc/clawrium-test-host-platform
fi
if test "${CLAWRIUM_TEST_CLEAN_HOST:-}" != 1; then
  printf '%s\n' "$CLAWRIUM_TEST_SSH_AUTHORIZED_KEY" > /home/clawtest/.ssh/authorized_keys
  chown clawtest:clawtest /home/clawtest/.ssh/authorized_keys
  chmod 600 /home/clawtest/.ssh/authorized_keys
fi
ssh-keygen -A >/dev/null 2>&1
if test -f /run/model-service-ca/ca.crt; then
  # Appending is instant; rebuilding the bundle would delay sshd past the
  # point where fixtures first connect after a restart.
  cat /run/model-service-ca/ca.crt >>/etc/ssl/certs/ca-certificates.crt
fi
if test "${CLAWRIUM_TEST_CLEAN_HOST:-}" = 1; then
  # The test host is enrolled the normal way, so it starts with no account
  # or privilege that enrollment itself would have to create.
  userdel -r clawtest >/dev/null 2>&1
  rm -f /etc/sudoers.d/clawtest
  exec /usr/sbin/sshd -D -e -p 2222 -o PasswordAuthentication=no -o PermitRootLogin=no
fi
# clawtest is retained for #1120 compatibility; #1121's literal setup block
# creates the kernel-selected clawrium account and must be able to SSH as it.
exec /usr/sbin/sshd -D -e -p 2222 -o PasswordAuthentication=no -o PermitRootLogin=no
