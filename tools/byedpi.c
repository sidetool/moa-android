// The embedded server may be killed before its normal shutdown handler runs.
// Tie the packaged proxy to the same parent lifetime as the other Android tools.
#include <signal.h>
#include <sys/prctl.h>
#include <unistd.h>

__attribute__((constructor)) static void watch_parent(void) {
    pid_t parent = getppid();
    if (parent <= 1 || prctl(PR_SET_PDEATHSIG, SIGKILL) || getppid() != parent)
        _exit(70);
}
