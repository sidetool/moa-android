// The Android app launches this helper twice. List lengths and raw names,
// then return only the requested regular files, in archive order. The input
// arrives on stdin. No path from the archive is ever opened on disk.
#include <archive.h>
#include <archive_entry.h>
#include <locale.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/prctl.h>
#include <sys/resource.h>
#include <unistd.h>

enum { INVALID = 1, TOO_LARGE = 2, MAX_BYTES = 40 * 1024 * 1024, MAX_ENTRIES = 1000 };

static void restrict_process(void) {
    const pid_t parent = getppid();
    struct rlimit cpu = {8, 8};
    if (parent == 1 || prctl(PR_SET_PDEATHSIG, SIGKILL) || parent != getppid()
        || setrlimit(RLIMIT_CPU, &cpu)) exit(INVALID);

    // Android's allocator may already have large virtual reservations at startup.
    FILE *statm = fopen("/proc/self/statm", "r");
    unsigned long pages = 0;
    if (statm) {
        if (fscanf(statm, "%lu", &pages) != 1) pages = 0;
        fclose(statm);
    }
    rlim_t bytes = pages * sysconf(_SC_PAGESIZE) + 256 * 1024 * 1024;
    struct rlimit memory;
    if (getrlimit(RLIMIT_AS, &memory)) exit(INVALID);
    if (bytes < memory.rlim_cur) {
        memory.rlim_cur = memory.rlim_max = bytes;
        if (setrlimit(RLIMIT_AS, &memory)) exit(INVALID);
    }
}

static void copy_member(struct archive *reader, size_t expected) {
    char block[64 * 1024];
    la_ssize_t n;
    while ((n = archive_read_data(reader, block, sizeof(block))) > 0) {
        if ((size_t)n > expected || fwrite(block, 1, n, stdout) != (size_t)n) exit(INVALID);
        expected -= n;
    }
    if (n < 0 || expected) exit(INVALID);
}

int main(int argc, char **argv) {
    restrict_process();
    setlocale(LC_ALL, "C.UTF-8");
    if (argc < 2 || argc > 34) return INVALID;
    size_t length = strtoul(argv[1], NULL, 10);
    if (!length || length > MAX_BYTES) return TOO_LARGE;
    void *input = malloc(length);
    if (!input || fread(input, 1, length, stdin) != length) return INVALID;

    struct archive *reader = archive_read_new();
    if (!reader || archive_read_support_format_zip_seekable(reader) != ARCHIVE_OK
        || archive_read_support_format_7zip(reader) != ARCHIVE_OK
        || archive_read_support_format_rar(reader) != ARCHIVE_OK
        || archive_read_support_format_rar5(reader) != ARCHIVE_OK
        || archive_read_support_format_tar(reader) != ARCHIVE_OK
        || archive_read_open_memory(reader, input, length) != ARCHIVE_OK) return INVALID;

    struct archive_entry *entry;
    int status, next = 2, count = 0;
    size_t total = 0;
    while ((status = archive_read_next_header(reader, &entry)) == ARCHIVE_OK) {
        if (++count > MAX_ENTRIES) return TOO_LARGE;
        int64_t size = archive_entry_size(entry);
        if (size < 0 || archive_entry_is_encrypted(entry)) return INVALID;
        if ((uint64_t)size > MAX_BYTES - total) return TOO_LARGE;
        total += size;
        const char *name = archive_entry_filetype(entry) == AE_IFREG &&
            !archive_entry_symlink(entry) && !archive_entry_hardlink(entry)
            ? archive_entry_pathname(entry) : NULL;
        if (argc == 2) {
            size_t len = name ? strlen(name) : 0;
            if (len > 65535) return TOO_LARGE;
            // Android ABIs are little-endian. Include skipped members in counts.
            const uint32_t header[] = {(uint32_t)size, (uint32_t)len};
            if (fwrite(header, 1, sizeof(header), stdout) != sizeof(header)
                || (len && fwrite(name, 1, len, stdout) != len)) return INVALID;
        } else if (next < argc && count == strtol(argv[next], NULL, 10)) {
            if (!name || !*name) return INVALID;
            copy_member(reader, size);
            next++;
        }
    }
    if (status != ARCHIVE_EOF || next != argc || archive_read_free(reader) != ARCHIVE_OK) return INVALID;
    free(input);
    return fflush(stdout) ? INVALID : 0;
}
