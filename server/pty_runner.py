import fcntl
import json
import os
import pty
import resource
import selectors
import signal
import struct
import sys
import termios
import time


def emit(msg: dict) -> None:
    sys.stdout.write(json.dumps(msg) + "\n")
    sys.stdout.flush()


def set_winsize(fd: int, rows: int, cols: int) -> None:
    try:
        rows = max(5, min(200, int(rows)))
        cols = max(20, min(400, int(cols)))
        winsize = struct.pack("HHHH", rows, cols, 0, 0)
        fcntl.ioctl(fd, termios.TIOCSWINSZ, winsize)
    except Exception:
        pass


def signal_name(sig: int) -> str:
    try:
        return signal.Signals(sig).name
    except ValueError:
        return f"SIG{sig}"


def main() -> int:
    if len(sys.argv) < 2:
        emit({"type": "error", "message": "Missing runner configuration"})
        return 1

    try:
        cfg = json.loads(sys.argv[1])
    except Exception as exc:
        emit({"type": "error", "message": f"Invalid config: {exc}"})
        return 1

    cmd = cfg["cmd"]
    cwd = cfg["cwd"]
    cpu_limit = max(1, min(30, int(cfg.get("cpu_limit_sec", 5))))
    wall_timeout = max(1, min(60, int(cfg.get("wall_timeout_sec", 15))))
    mem_limit_mb = max(32, min(512, int(cfg.get("mem_limit_mb", 256))))
    fsize_limit_mb = max(1, min(16, int(cfg.get("fsize_limit_mb", 2))))
    max_output_bytes = max(16384, min(1048576, int(cfg.get("max_output_kb", 512)) * 1024))
    is_node = bool(cfg.get("is_node", False))
    cols = int(cfg.get("cols", 80))
    rows = int(cfg.get("rows", 24))

    clean_env = {
        "PATH": "/usr/local/bin:/usr/bin:/bin",
        "HOME": cwd,
        "TMPDIR": cwd,
        "TERM": "xterm-256color",
        "LANG": "C.UTF-8",
        "LC_ALL": "C.UTF-8",
    }

    start_time = time.monotonic()
    pid, master_fd = pty.fork()

    if pid == 0:
        # Child process inside new PTY session
        try:
            os.chdir(cwd)
            # Disable core dumps
            resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
            # CPU time limit in seconds
            resource.setrlimit(resource.RLIMIT_CPU, (cpu_limit, cpu_limit))
            # File size limit in bytes
            fsize_bytes = fsize_limit_mb * 1024 * 1024
            resource.setrlimit(resource.RLIMIT_FSIZE, (fsize_bytes, fsize_bytes))
            # Open file descriptors limit
            resource.setrlimit(resource.RLIMIT_NOFILE, (64, 64))
            # Process/thread limit (Node needs a few threads for libuv/V8)
            nproc_cap = 64 if is_node else 32
            try:
                soft_np, hard_np = resource.getrlimit(resource.RLIMIT_NPROC)
                target_np = min(nproc_cap, hard_np) if hard_np != resource.RLIM_INFINITY else nproc_cap
                resource.setrlimit(resource.RLIMIT_NPROC, (target_np, target_np))
            except Exception:
                pass

            # Memory limit
            mem_bytes = mem_limit_mb * 1024 * 1024
            if is_node:
                # V8 reserves large virtual address space; enforce RLIMIT_DATA instead of strict RLIMIT_AS
                try:
                    resource.setrlimit(resource.RLIMIT_DATA, (mem_bytes, mem_bytes))
                except Exception:
                    pass
            else:
                try:
                    resource.setrlimit(resource.RLIMIT_AS, (mem_bytes, mem_bytes))
                except Exception:
                    pass

            os.execvpe(cmd[0], cmd, clean_env)
        except Exception as exc:
            sys.stderr.write(f"Sandbox exec failed: {exc}\n")
            os._exit(127)

    # Parent process
    set_winsize(master_fd, rows, cols)
    os.set_blocking(master_fd, False)
    os.set_blocking(sys.stdin.fileno(), False)

    sel = selectors.DefaultSelector()
    sel.register(master_fd, selectors.EVENT_READ, "pty")
    sel.register(sys.stdin.fileno(), selectors.EVENT_READ, "ctrl")

    total_output_bytes = 0
    timed_out = False
    output_exceeded = False
    stdin_buf = ""
    child_done = False

    def kill_child(sig: int = signal.SIGKILL) -> None:
        try:
            os.killpg(pid, sig)
        except ProcessLookupError:
            pass
        except Exception:
            try:
                os.kill(pid, sig)
            except Exception:
                pass

    while not child_done:
        elapsed = time.monotonic() - start_time
        remaining = wall_timeout - elapsed
        if remaining <= 0:
            timed_out = True
            kill_child(signal.SIGKILL)
            break

        events = sel.select(timeout=min(0.1, remaining))
        for key, _ in events:
            if key.data == "pty":
                try:
                    chunk = os.read(master_fd, 4096)
                    if not chunk:
                        child_done = True
                        break
                    total_output_bytes += len(chunk)
                    if total_output_bytes > max_output_bytes:
                        output_exceeded = True
                        emit({
                            "type": "output",
                            "data": chunk[: max(0, len(chunk) - (total_output_bytes - max_output_bytes))].decode("utf-8", errors="replace"),
                        })
                        kill_child(signal.SIGKILL)
                        child_done = True
                        break
                    emit({"type": "output", "data": chunk.decode("utf-8", errors="replace")})
                except BlockingIOError:
                    pass
                except OSError:
                    child_done = True
                    break

            elif key.data == "ctrl":
                try:
                    raw = os.read(sys.stdin.fileno(), 4096)
                    if not raw:
                        # Control pipe closed -> terminate sandboxed child
                        kill_child(signal.SIGKILL)
                        child_done = True
                        break
                    stdin_buf += raw.decode("utf-8", errors="replace")
                    while "\n" in stdin_buf:
                        line, stdin_buf = stdin_buf.split("\n", 1)
                        if not line.strip():
                            continue
                        try:
                            msg = json.loads(line)
                            mtype = msg.get("type")
                            if mtype == "stdin":
                                payload = msg.get("data", "")
                                if isinstance(payload, str) and payload:
                                    os.write(master_fd, payload.encode("utf-8"))
                            elif mtype == "resize":
                                set_winsize(master_fd, msg.get("rows", 24), msg.get("cols", 80))
                            elif mtype == "signal":
                                sname = msg.get("signal", "SIGINT")
                                sig_map = {
                                    "SIGINT": signal.SIGINT,
                                    "SIGTERM": signal.SIGTERM,
                                    "SIGKILL": signal.SIGKILL,
                                }
                                target_sig = sig_map.get(sname, signal.SIGINT)
                                if target_sig == signal.SIGINT:
                                    # Send Ctrl+C byte to PTY so foreground process group handles it naturally
                                    os.write(master_fd, b"\x03")
                                else:
                                    kill_child(target_sig)
                        except Exception:
                            pass
                except BlockingIOError:
                    pass
                except OSError:
                    pass

        # Drain check if child exited without closing PTY yet
        if not child_done:
            try:
                wpid, status, rusage = os.wait4(pid, os.WNOHANG)
                if wpid == pid:
                    # Drain any remaining PTY bytes before finishing
                    while True:
                        try:
                            chunk = os.read(master_fd, 4096)
                            if not chunk:
                                break
                            if total_output_bytes + len(chunk) <= max_output_bytes:
                                total_output_bytes += len(chunk)
                                emit({"type": "output", "data": chunk.decode("utf-8", errors="replace")})
                            else:
                                output_exceeded = True
                                break
                        except Exception:
                            break
                    exit_code = os.waitstatus_to_exitcode(status) if os.WIFEXITED(status) else None
                    sig_num = os.WTERMSIG(status) if os.WIFSIGNALED(status) else None
                    wall_ms = int((time.monotonic() - start_time) * 1000)
                    cpu_ms = int((rusage.ru_utime + rusage.ru_stime) * 1000)
                    peak_kb = int(rusage.ru_maxrss)
                    emit({
                        "type": "exit",
                        "stats": {
                            "exitCode": exit_code,
                            "signal": signal_name(sig_num) if sig_num else None,
                            "wallTimeMs": wall_ms,
                            "cpuTimeMs": cpu_ms,
                            "peakMemoryKb": peak_kb,
                            "timedOut": timed_out,
                            "outputLimitExceeded": output_exceeded,
                        },
                    })
                    sel.close()
                    os.close(master_fd)
                    return 0
            except ChildProcessError:
                child_done = True

    # Reap child after forced termination (timeout or output limit)
    try:
        wpid, status, rusage = os.wait4(pid, 0)
        exit_code = os.waitstatus_to_exitcode(status) if os.WIFEXITED(status) else None
        sig_num = os.WTERMSIG(status) if os.WIFSIGNALED(status) else None
        wall_ms = int((time.monotonic() - start_time) * 1000)
        cpu_ms = int((rusage.ru_utime + rusage.ru_stime) * 1000)
        peak_kb = int(rusage.ru_maxrss)
    except Exception:
        exit_code = None
        sig_num = signal.SIGKILL
        wall_ms = int((time.monotonic() - start_time) * 1000)
        cpu_ms = 0
        peak_kb = 0

    emit({
        "type": "exit",
        "stats": {
            "exitCode": exit_code,
            "signal": signal_name(sig_num) if sig_num else None,
            "wallTimeMs": wall_ms,
            "cpuTimeMs": cpu_ms,
            "peakMemoryKb": peak_kb,
            "timedOut": timed_out,
            "outputLimitExceeded": output_exceeded,
        },
    })
    try:
        sel.close()
        os.close(master_fd)
    except Exception:
        pass
    return 0


if __name__ == "__main__":
    sys.exit(main())
