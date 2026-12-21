FROM ubuntu:24.04

RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends openssh-server python3 sudo \
 && rm -rf /var/lib/apt/lists/* \
 && useradd -m -s /bin/sh clawtest \
 && mkdir -p /run/sshd /home/clawtest/.ssh \
 && chown -R clawtest:clawtest /home/clawtest/.ssh \
 && chmod 700 /home/clawtest/.ssh

COPY entrypoint.sh /usr/local/bin/clawrium-test-sshd
COPY uname /usr/local/bin/uname
RUN chmod 755 /usr/local/bin/clawrium-test-sshd /usr/local/bin/uname

EXPOSE 2222
ENTRYPOINT ["/usr/local/bin/clawrium-test-sshd"]
