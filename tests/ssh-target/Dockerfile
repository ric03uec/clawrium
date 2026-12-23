FROM ubuntu:24.04

RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends ca-certificates openssh-server python3 sudo \
 && rm -rf /var/lib/apt/lists/* \
 && useradd -m -s /bin/sh clawtest \
&& printf 'clawtest ALL=(ALL) NOPASSWD:ALL\n' > /etc/sudoers.d/clawtest \
&& chmod 440 /etc/sudoers.d/clawtest \
 && mkdir -p /run/sshd /home/clawtest/.ssh \
 && chown -R clawtest:clawtest /home/clawtest/.ssh \
 && chmod 700 /home/clawtest/.ssh \
 && mv /usr/bin/uname /usr/bin/uname.real

COPY entrypoint.sh /usr/local/bin/clawrium-test-sshd
COPY uname /usr/bin/uname
RUN chmod 755 /usr/local/bin/clawrium-test-sshd /usr/bin/uname

EXPOSE 2222
ENTRYPOINT ["/usr/local/bin/clawrium-test-sshd"]
