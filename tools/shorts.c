// APK-installed PIE. Keep the interpreter entry point fixed and pass CLI arguments unchanged.
#include <signal.h>
#include <stdlib.h>
#include <sys/prctl.h>
#include <unistd.h>

extern int Py_BytesMain(int argc, char **argv);

int main(int argc, char **argv) {
    pid_t parent = getppid();
    if (parent == 1 || prctl(PR_SET_PDEATHSIG, SIGKILL) || getppid() != parent) return 70;
    if (argc < 2) return 64;
    char **args = calloc((size_t)argc + 6, sizeof(*args));
    if (!args) return 71;
    args[0] = argv[0];
    args[1] = "-S";  // no site or third-party .pth files
    args[2] = "-P";  // no implicit script or working directory on sys.path
    args[3] = "-B";
    args[4] = "-u";
    args[5] = "shorts/start.py";
    for (int index = 1; index < argc; ++index) args[index + 5] = argv[index];
    int result = Py_BytesMain(argc + 5, args);
    free(args);
    return result;
}
