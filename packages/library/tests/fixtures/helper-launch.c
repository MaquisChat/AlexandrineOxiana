#include <errno.h>
#include <fcntl.h>
#include <signal.h>
#include <stdio.h>
#include <string.h>
#include <sys/resource.h>
#include <unistd.h>
#if defined(__linux__)
#include <sys/prctl.h>
#endif

/* Inspect the descriptors before a runtime gets the chance to reuse them. */
int main(int argc, char **argv) {
    if (argc != 2) return 1;
    for (int fd = 0; fd < 3; ++fd) {
        if (fcntl(fd, F_GETFD) == -1) return 2;
    }
    if (strcmp(argv[1], "--reference") == 0) {
        /* Measure the parent's limits with both test descriptors inherited. */
        if (fcntl(142, F_GETFD) == -1 || fcntl(145, F_GETFD) == -1) return 6;
    } else {
        if (strcmp(argv[1], "two words") != 0) return 1;
        for (int fd = 3; fd <= 145; ++fd) {
            if (fcntl(fd, F_GETFD) != -1 || errno != EBADF) return 3;
        }
    }
    struct rlimit core;
    if (getrlimit(RLIMIT_CORE, &core) != 0) return 4;
    int death = 0;
#if defined(__linux__)
    if (prctl(PR_GET_PDEATHSIG, &death) != 0) return 5;
#endif
    printf("%ld %ld %d %d %d\n", (long)getpid(), (long)getppid(),
           core.rlim_cur == 0, core.rlim_max == 0, death == SIGKILL);
    return 127;
}
