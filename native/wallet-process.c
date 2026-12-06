#define _DARWIN_C_SOURCE
#define _GNU_SOURCE
#include <errno.h>
#include <poll.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <fcntl.h>
#include <stdint.h>
#include <sys/socket.h>
#include <sys/wait.h>
#include <sys/stat.h>
#include <sys/un.h>
#include <time.h>
#include <unistd.h>
#if defined(__APPLE__) || defined(WALLET_TEST_GROUP_PIN)
static pid_t pinned_group;
static int signal_leader(int sig) {
    // Membership reserves the leader's PID even after its death. Signal only
    // the leader, never the group. No signal is possible without that pin.
    return pinned_group > 1 && getpgrp() == pinned_group ? kill(pinned_group, sig) : -1;
}
#endif
#ifdef __APPLE__
#include <mach/message.h>
#include <dlfcn.h>
#include <sys/event.h>
static int (*signal_peer)(audit_token_t *, int);
static audit_token_t peer;
static int target_signal(int sig) {
    if (signal_peer) return signal_peer(&peer, sig);
    return signal_leader(sig);
}
static int watch_exit(pid_t pid) {
    int death = kqueue();
    struct kevent change;
    EV_SET(&change, pid, EVFILT_PROC, EV_ADD, NOTE_EXIT, 0, NULL);
    if (death < 0 || kevent(death, &change, 1, NULL, 0, NULL) < 0) return -1;
    return death;
}
#else
#include <sys/syscall.h>
static int process_fd;
static int watch_exit(pid_t pid) { return syscall(SYS_pidfd_open, pid, 0); }
static int target_signal(int sig) {
#ifdef WALLET_TEST_GROUP_PIN
    return signal_leader(sig);
#else
    return syscall(SYS_pidfd_send_signal, process_fd, sig, NULL, 0);
#endif
}
#endif
static int64_t millis(void) {
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC, &t);
    return (int64_t)t.tv_sec * 1000 + t.tv_nsec / 1000000;
}
static int wait_fd(int fd, int timeout) {
    struct pollfd p = {.fd = fd, .events = POLLIN};
    return poll(&p, 1, timeout);
}
#if defined(__APPLE__) || defined(WALLET_TEST_GROUP_PIN)
// A launch agent and a terminal need not share a POSIX session. Transfer the
// existing pipes, lock and authenticated socket to a one-shot launch agent.
// Only that guard can stop the wallet.
static int session_socket(const char *path, int server) {
    struct sockaddr_un addr = {.sun_family = AF_UNIX};
    if (strlen(path) >= sizeof(addr.sun_path)) return -1;
    strcpy(addr.sun_path, path);
    int fd = socket(AF_UNIX, SOCK_STREAM, 0);
    if (fd < 0) return -1;
    if (server ? bind(fd, (struct sockaddr *)&addr, sizeof(addr)) || listen(fd, 1)
               : connect(fd, (struct sockaddr *)&addr, sizeof(addr))) {
        close(fd);
        return -1;
    }
    return fd;
}

static int session_fds(int sock, int sending, int connected) {
    const int targets[] = {0, 1, 3, 4};
    size_t count = connected ? 4 : 3;
    char byte = 0;
    struct iovec vec = {.iov_base = &byte, .iov_len = 1};
    union { struct cmsghdr align; char data[CMSG_SPACE(sizeof(targets))]; } control = {0};
    struct msghdr msg = {0};
    msg.msg_iov = &vec;
    msg.msg_iovlen = 1;
    msg.msg_control = control.data;
    msg.msg_controllen = CMSG_SPACE(count * sizeof(int));
    struct cmsghdr *hdr = CMSG_FIRSTHDR(&msg);
    if (sending) {
        hdr->cmsg_level = SOL_SOCKET;
        hdr->cmsg_type = SCM_RIGHTS;
        hdr->cmsg_len = CMSG_LEN(count * sizeof(int));
        memcpy(CMSG_DATA(hdr), targets, count * sizeof(int));
        return sendmsg(sock, &msg, 0) == 1;
    }
    if (recvmsg(sock, &msg, 0) != 1 || (msg.msg_flags & MSG_CTRUNC)) return 0;
    hdr = CMSG_FIRSTHDR(&msg);
    if (!hdr || hdr->cmsg_level != SOL_SOCKET || hdr->cmsg_type != SCM_RIGHTS ||
        hdr->cmsg_len != CMSG_LEN(count * sizeof(int))) return 0;
    int passed[5], copies[5];
    memcpy(passed, CMSG_DATA(hdr), count * sizeof(int));
    for (size_t i = 0; i < count; i++) {
        copies[i] = fcntl(passed[i], F_DUPFD, 10);
        if (copies[i] < 0) return 0;
        close(passed[i]);
    }
    for (size_t i = 0; i < count; i++) {
        if (dup2(copies[i], targets[i]) < 0) return 0;
        close(copies[i]);
    }
    return 1;
}

// Do not pass an authenticated wallet connection to the first process that
// happens to connect. Desktop names the one-shot process the manager started.
static int launched_peer(int fd, pid_t pid) {
#ifdef __APPLE__
    audit_token_t token;
    socklen_t len = sizeof(token);
    return !getsockopt(fd, SOL_LOCAL, LOCAL_PEERTOKEN, &token, &len) &&
           len == sizeof(token) && token.val[5] == (unsigned)pid && token.val[1] == getuid();
#else
    struct ucred peer;
    socklen_t len = sizeof(peer);
    return !getsockopt(fd, SOL_SOCKET, SO_PEERCRED, &peer, &len) && peer.pid == pid && peer.uid == getuid();
#endif
}

static int transfer_guard(int death, int connected) {
    char path[sizeof(((struct sockaddr_un *)0)->sun_path)];
    char dir[sizeof(path) - sizeof("/peer") + 1];
    const char *base = getenv("TMPDIR");
    if (!base || *base != '/' || strlen(base) + sizeof("/agenc-pin-XXXXXX") > sizeof(dir)) base = "/tmp";
    snprintf(dir, sizeof(dir), "%s/agenc-pin-XXXXXX", base);
    if (!mkdtemp(dir)) return 1;
    snprintf(path, sizeof(path), "%s/peer", dir);
    int server = session_socket(path, 1), client = -1;
    if (server >= 0 && printf("session %s\n", path) > 0) {
        char line[48];
        int pid;
        if (wait_fd(0, 15000) == 1 && fgets(line, sizeof(line), stdin) &&
            sscanf(line, "P %d", &pid) == 1 && pid > 1 && wait_fd(server, 15000) == 1) {
            client = accept(server, NULL, NULL);
            if (client >= 0 && (!launched_peer(client, pid) || wait_fd(death, 0) != 0)) {
                close(client);
                client = -1;
            }
        }
    }
    if (server >= 0) close(server);
    unlink(path);
    rmdir(dir);
    if (client < 0 || !session_fds(client, 1, connected)) return 1;
    char result = 1;
    return read(client, &result, 1) == 1 && result == 0 && wait_fd(death, 0) == 1 ? 0 : 1;
}
#endif
static int guard(int argc, char **argv) {
    int connected = argc == 5 && strcmp(argv[4], "peer") == 0;
    if (argc != 4 && !connected) return 2;
    if (setpgid(0, 0) != 0 && getpgrp() != getpid()) return 1;
    pid_t pid = atoi(argv[1]);
    if (pid <= 1 || pid == getpid()) return 2;
    setvbuf(stdin, NULL, _IONBF, 0);
    setvbuf(stdout, NULL, _IONBF, 0);
    signal(SIGPIPE, SIG_IGN);
    int death = watch_exit(pid);
    if (death < 0) return 1;
#ifdef __APPLE__
    signal_peer = dlsym(RTLD_DEFAULT, "proc_signal_with_audittoken");
#else
    process_fd = death;
#endif
#if defined(__APPLE__) || defined(WALLET_TEST_GROUP_PIN)
#ifdef WALLET_TEST_GROUP_PIN
    {
#else
    if (!signal_peer) {
#endif
        // Older macOS: join the launch agent's process group before checking the
        // socket peer. Keep an exit witness outside the group, since launchd can
        // collect group members when the leader exits.
        if (getsid(0) != getsid(pid)) return transfer_guard(death, connected);
        pid_t member = fork();
        if (member < 0) return 1;
        if (member > 0) {
            int status;
            if (waitpid(member, &status, 0) != member) return 1;
            if (WIFEXITED(status)) return WEXITSTATUS(status);
            return wait_fd(death, 0) == 1 ? 0 : 1;
        }
        if (setpgid(0, pid) != 0 || getpgid(pid) != pid) return 1;
        pinned_group = pid;
#ifdef __APPLE__
        // A kqueue descriptor does not survive fork.
        death = watch_exit(pid);
        if (death < 0) return 1;
        signal_peer = NULL;
#endif
    }
#endif
    // Prove the pinned process serves this profile's socket. Send no request.
    int fd = 4;
    if (!connected) {
        struct sockaddr_un addr = {.sun_family = AF_UNIX};
        if (strlen(argv[2]) >= sizeof(addr.sun_path)) return 1;
        strcpy(addr.sun_path, argv[2]);
        fd = socket(AF_UNIX, SOCK_STREAM, 0);
        if (fd < 0 || fcntl(fd, F_SETFL, O_NONBLOCK) < 0 || connect(fd, (struct sockaddr *)&addr, sizeof(addr)) < 0) return 1;
    } else {
        // The authenticated owner socket may already have the last backlog
        // slot. Check it is still live after pinning the process.
        struct pollfd owner = {.fd = fd, .events = 0};
        if (poll(&owner, 1, 0) != 0) return 1;
    }
#ifdef __APPLE__
    socklen_t size = sizeof(peer);
    if (getsockopt(fd, SOL_LOCAL, LOCAL_PEERTOKEN, &peer, &size) || peer.val[5] != (unsigned)pid || peer.val[1] != getuid()) return 1;
#else
    struct ucred peer;
    socklen_t size = sizeof(peer);
    if (getsockopt(fd, SOL_SOCKET, SO_PEERCRED, &peer, &size) || peer.pid != pid || peer.uid != getuid()) return 1;
#endif
    close(fd);
    if (wait_fd(death, 0) != 0) return 1;
    // Desktop passes the already opened service.lock as fd 3. Check that the
    // current pathname still identifies that inode after binding the process.
    struct stat pinned, current;
    if (fstat(3, &pinned) || lstat(argv[3], &current) || !S_ISREG(current.st_mode) ||
        pinned.st_dev != current.st_dev || pinned.st_ino != current.st_ino) return 1;
    if (puts("bound") < 0) return 1;
    // Keep the verified process handle across attempts. No later operation
    // connects to the wallet or resolves a service name.
    for (;;) {
        struct pollfd idle[] = {{.fd = 0, .events = POLLIN}, {.fd = death, .events = POLLIN}};
        if (poll(idle, 2, -1) < 1 || idle[1].revents) return 1;
        char line[80], mode;
        int grace, limit;
        if (!fgets(line, sizeof(line), stdin)) return 1;
        if (sscanf(line, "%c %d %d", &mode, &grace, &limit) != 3 ||
            mode != 'C' || grace < 1 || limit < 1) return 1;
        if (lstat(argv[3], &current) || current.st_dev != pinned.st_dev || current.st_ino != pinned.st_ino) return 1;
        const int64_t end = millis() + limit;
        if (puts("ready") < 0 || !fgets(line, sizeof(line), stdin)) return 1;
        if (strcmp(line, "R\n") == 0) {
            if (puts("released") < 0) return 1;
            continue;
        }
        if (strcmp(line, "X\n") != 0 || millis() >= end || target_signal(SIGTERM)) return 1;
        int remaining = (int)(end - millis());
        if (remaining <= grace) grace = remaining > 1 ? remaining - 1 : 0;
        if (wait_fd(death, grace) != 1) {
            if (millis() >= end) return 1;
            if (target_signal(SIGKILL) && wait_fd(death, 0) != 1) return 1;
        }
        remaining = (int)(end - millis());
        return wait_fd(death, remaining > 0 ? remaining : 0) == 1 ? 0 : 1;
    }
}

int main(int argc, char **argv) {
#if defined(__APPLE__) || defined(WALLET_TEST_GROUP_PIN)
    if (argc >= 6 && strcmp(argv[1], "--in-session") == 0) {
        if (getsid(0) != getsid(atoi(argv[3]))) return 1;
        int client = session_socket(argv[2], 0);
        if (client < 0) return 1;
        int reply = fcntl(client, F_DUPFD, 10);
        close(client);
        if (reply < 0 || !session_fds(reply, 0, argc == 7)) return 1;
        char result = (char)guard(argc - 2, argv + 2);
        return write(reply, &result, 1) == 1 ? result : 1;
    }
#endif
    return guard(argc, argv);
}
