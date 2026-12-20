// Android packages this PIE next to libnode. This also lets MOA launch its existing
// restricted QuickJS helper with process.execPath and a scrubbed environment.
#include <sys/prctl.h>
#include <sys/resource.h>
#include <unistd.h>
#include <signal.h>
#include <cstring>
namespace node { int Start(int argc, char** argv); }

int main(int argc, char** argv) {
    auto parent = getppid();
    if (parent == 1 || prctl(PR_SET_PDEATHSIG, SIGKILL) || getppid() != parent) return 70;
    if (argc > 1 && std::strstr(argv[1], "/skip-worker.js"))
        setpriority(PRIO_PROCESS, 0, 10);
    return node::Start(argc, argv);
}
