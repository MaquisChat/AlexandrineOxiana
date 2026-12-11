/* Native reference for the Rust shell's download-folder descriptor. Smoke test only. */
#define _DARWIN_C_SOURCE
#include <fcntl.h>
#include <inttypes.h>
#include <stdio.h>
#include <string.h>
#include <sys/attr.h>
#include <sys/stat.h>
#include <unistd.h>

int main(int argc, char **argv) {
    if (argc != 2) return 1;
    int fd = open(argv[1], O_RDONLY | O_DIRECTORY | O_NOFOLLOW);
    if (fd < 0) return 2;

    struct stat info;
    struct attrlist attrs = {
        .bitmapcount = ATTR_BIT_MAP_COUNT,
        .volattr = ATTR_VOL_INFO | ATTR_VOL_UUID,
    };
    uint32_t length;
    unsigned char uuid[sizeof(length) + 16];
    int ok = fstat(fd, &info) == 0 && fgetattrlist(fd, &attrs, uuid, sizeof(uuid), 0) == 0;
    close(fd);
    if (!ok) return 3;
    memcpy(&length, uuid, sizeof(length));
    if (length != sizeof(uuid)) return 4;

    printf("%" PRIuMAX " %" PRIdMAX " %ld ", (uintmax_t)info.st_ino,
           (intmax_t)info.st_birthtimespec.tv_sec, info.st_birthtimespec.tv_nsec);
    for (size_t i = sizeof(length); i < sizeof(uuid); i++) printf("%02x", (unsigned int)uuid[i]);
    puts("");
    return 0;
}
