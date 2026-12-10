// Print the PIDs whose current executable is at or below one of the paths.
// proc_pidpath resolves the executable vnode even after its bundle is renamed.
// No command lines, environment variables or process names are consulted. `--path <pid>` prints one process's path.
#define _DARWIN_C_SOURCE
#include <errno.h>
#include <libproc.h>
#include <limits.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

static int inspect(pid_t pid, char **paths, int count) {
    char executable[PROC_PIDPATHINFO_MAXSIZE];
    if (proc_pidpath(pid, executable, sizeof(executable)) <= 0) {
        // A process that cannot be inspected is skipped, never an error: it exited between enumeration and
        // inspection (ESRCH, zombies), its program file is gone (ENOENT, an app replaced while it runs), or it
        // belongs to another user or the system (EPERM, EACCES). Only a process whose path is inside one of the
        // given bundles matters, and such a process always has a readable path.
        if (errno == ESRCH || errno == ENOENT || errno == EPERM || errno == EACCES) return 0;
        fprintf(stderr, "Could not inspect process %d: %s\n", pid, strerror(errno));
        return -1;
    }
    for (int i = 0; i < count; ++i) {
        if (!paths[i]) continue;
        size_t length = strlen(paths[i]);
        if (strncmp(executable, paths[i], length) == 0 &&
            (executable[length] == '\0' || executable[length] == '/')) {
            printf("%d\n", pid);
            break;
        }
    }
    return 0;
}

int main(int argc, char **argv) {
    // A single APFS operation leaves a launchable bundle at the installed path
    // even if the updater is killed during activation or rollback.
    if (argc == 4 && strcmp(argv[1], "--exchange") == 0) {
        if (renamex_np(argv[2], argv[3], RENAME_SWAP) == 0) return 0;
        perror("bundle exchange");
        return 1;
    }
    // `--path <pid>` prints the kernel's executable path for one process. It names what a process is without
    // reading its command line, environment or title. No output and status 1 when it cannot be read.
    if (argc == 3 && strcmp(argv[1], "--path") == 0) {
        char *end;
        long pid = strtol(argv[2], &end, 10);
        if (*end || pid <= 0 || pid > INT_MAX) return 1;
        char executable[PROC_PIDPATHINFO_MAXSIZE];
        if (proc_pidpath((pid_t)pid, executable, sizeof(executable)) <= 0) return 1;
        printf("%s\n", executable);
        return 0;
    }
    if (argc < 3) return 1;
    int count = argc - 2;
    char **paths = calloc(count, sizeof(*paths));
    if (!paths) return 1;
    for (int i = 0; i < count; ++i) {
        paths[i] = realpath(argv[i + 2], NULL);
        if (!paths[i] && errno != ENOENT) return 1;
    }
    if (strcmp(argv[1], "all") != 0) {
        char *end;
        long pid = strtol(argv[1], &end, 10);
        if (*end || pid <= 0 || pid > INT_MAX) return 1;
        return inspect((pid_t)pid, paths, count) < 0;
    }
    // Leave room for new processes. A full buffer is an incomplete scan.
    int bytes = proc_listpids(PROC_ALL_PIDS, 0, NULL, 0);
    if (bytes <= 0 || bytes > INT_MAX / 2) return 1;
    int capacity = bytes * 2;
    pid_t *pids = malloc(capacity);
    if (!pids) return 1;
    bytes = proc_listpids(PROC_ALL_PIDS, 0, pids, capacity);
    if (bytes <= 0 || bytes >= capacity) return 1;
    for (size_t i = 0; i < (size_t)bytes / sizeof(pid_t); ++i) {
        if (pids[i] > 0 && inspect(pids[i], paths, count) < 0) return 1;
    }
    return 0;
}
