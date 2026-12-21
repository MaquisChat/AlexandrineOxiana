#if defined(__APPLE__)
#define _DARWIN_C_SOURCE
#else
#define _GNU_SOURCE
#endif
#include <errno.h>
#include <fcntl.h>
#include <stdlib.h>
#include <string.h>
#include <sys/resource.h>
#include <unistd.h>

/* fd 3 carries one byte on failure and closes at exec on success. */
static void failed(void) {
    while (write(3, "!", 1) < 0 && errno == EINTR) {}
    _exit(127);
}

#if defined(__linux__)
#include <dirent.h>
#include <limits.h>
#include <signal.h>
#include <sys/prctl.h>
#include <sys/syscall.h>

static void close_extra(void) {
#ifdef SYS_close_range
    if (syscall(SYS_close_range, 4U, UINT_MAX, 0U) == 0) return;
    if (errno != ENOSYS) failed();
#endif
    /* /proc enumerates open descriptors even above a lowered soft limit.
       Linux proc_readfd_common uses fd + 2 as the directory position, so
       closing an earlier entry cannot skip a later one. This process has one thread. */
    DIR *dir = opendir("/proc/self/fd");
    if (dir == NULL) failed();
    for (;;) {
        errno = 0;
        struct dirent *entry = readdir(dir);
        if (entry == NULL) {
            if (errno != 0) failed();
            break;
        }
        if (entry->d_name[0] == '.') continue;
        char *end;
        long fd = strtol(entry->d_name, &end, 10);
        if (*end != '\0' || fd < 0 || fd > INT_MAX) failed();
        if (fd > 3 && fd != dirfd(dir) && close((int)fd) < 0) failed();
    }
    if (closedir(dir) != 0) failed();
}
#elif defined(__APPLE__)
#include <spawn.h>
extern char **environ;
#else
#error Unsupported job launcher platform
#endif

/* Only the helper form takes a parent PID and an absolute program name.
   The media worker keeps its original limits and PATH lookup. */
static void prepare_helper(const char *parent) {
    if (*parent < '1' || *parent > '9') failed();
    char *end;
    errno = 0;
    long expected = strtol(parent, &end, 10);
    if (errno != 0 || *end != '\0') failed();
    struct rlimit core = {0, 0};
    if (setrlimit(RLIMIT_CORE, &core) != 0) failed();
#if defined(__linux__)
    if (prctl(PR_SET_PDEATHSIG, SIGKILL) != 0) failed();
#endif
    /* Catch a parent lost before the death signal was armed. */
    if (getppid() != expected) failed();
}

int main(int argc, char **argv) {
    if (argc < 2 || fcntl(3, F_SETFD, FD_CLOEXEC) < 0) failed();
    int helper = strcmp(argv[1], "--helper") == 0;
    if (helper) {
        if (argc < 4 || argv[3][0] != '/') failed();
        prepare_helper(argv[2]);
        argv += 2;
    }
#if defined(__linux__)
    close_extra();
    if (helper) execv(argv[1], argv + 1);
    else execvp(argv[1], argv + 1);
#elif defined(__APPLE__)
    /* Darwin's SETEXEC replaces this PID; CLOEXEC_DEFAULT closes everything
       except descriptors explicitly inherited by file actions. */
    posix_spawnattr_t attr;
    posix_spawn_file_actions_t actions;
    if (posix_spawnattr_init(&attr) != 0 ||
        posix_spawnattr_setflags(&attr, POSIX_SPAWN_SETEXEC | POSIX_SPAWN_CLOEXEC_DEFAULT) != 0 ||
        posix_spawn_file_actions_init(&actions) != 0) failed();
    for (int fd = 0; fd < 3; ++fd) {
        if (posix_spawn_file_actions_addinherit_np(&actions, fd) != 0) failed();
    }
    if (helper) posix_spawn(NULL, argv[1], &actions, &attr, argv + 1, environ);
    else posix_spawnp(NULL, argv[1], &actions, &attr, argv + 1, environ);
#endif
    failed();
}
