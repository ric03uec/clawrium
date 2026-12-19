FROM alpine:3.21

RUN apk add --no-cache openssh \
 && adduser -D -s /bin/sh clawtest \
 && passwd -d clawtest \
 && mkdir -p /run/sshd /home/clawtest/.ssh \
 && chown -R clawtest:clawtest /home/clawtest/.ssh \
 && chmod 700 /home/clawtest/.ssh

COPY entrypoint.sh /usr/local/bin/clawrium-test-sshd
RUN chmod 755 /usr/local/bin/clawrium-test-sshd

EXPOSE 2222
ENTRYPOINT ["/usr/local/bin/clawrium-test-sshd"]
