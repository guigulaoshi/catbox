#!/usr/bin/python3
# 伪终端的桥（终端服务 term-server.mjs 用，一个会话一个）：在伪终端里跑一条命令，
# 标准输入收到什么就写给它，它输出什么就写到标准输出；第 3 号口收控制（一行 “resize 列 行”）。
# 命令行程序接着伪终端才会进交互模式（见 SKILL.md「剪辑页」）。只用 Python 自带的库。
# 用法：pty-bridge.py 列 行 命令 [参数…]   （工作目录、环境变量由调用的一方给）
import fcntl, os, pty, select, signal, struct, subprocess, sys, termios, time


class Stop(Exception):
    pass


def resize(fd, cols, rows):
    cols, rows = max(20, min(500, cols)), max(5, min(200, rows))
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack('HHHH', rows, cols, 0, 0))


# 会话收掉时把这个终端上的进程都带走：终端服务重启后，shell 和里面的 Claude 要是没退就成了孤儿，
# 再点开同一条，同一段对话就有两个进程在接。所以不指望“关了终端它们自己会退”：先挂断，等一下，还活着的直接结束。
def sweep(fd, pid, tty):
    try:
        os.close(fd)
    except OSError:
        pass
    targets = [['-t', tty]] if tty and tty != '??' else []
    code = None
    for sig, wait in (('-HUP', 1.5), ('-KILL', 0.3)):
        for t in targets:
            subprocess.run(['/usr/bin/pkill', sig] + t, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        try:
            os.kill(pid, signal.SIGHUP if sig == '-HUP' else signal.SIGKILL)
        except ProcessLookupError:
            pass
        end = time.time() + wait
        while time.time() < end:
            try:
                done, status = os.waitpid(pid, os.WNOHANG)
            except ChildProcessError:
                done, status = 0, 0
                if code is None:
                    code = 0
            if done:
                code = os.WEXITSTATUS(status) if os.WIFEXITED(status) else 1
            if code is not None:
                break
            time.sleep(0.1)
        # 直接子进程退了也接着走完：同一终端上没理会挂断的，等够了照样结束
        if code is not None and sig == '-HUP':
            left = end - time.time()
            if targets and left > 0 and any(subprocess.run(['/usr/bin/pgrep'] + t, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode == 0 for t in targets):
                time.sleep(left)
    return 1 if code is None else code


def main():
    cols, rows, cmd = int(sys.argv[1]), int(sys.argv[2]), sys.argv[3:]
    pid, fd = pty.fork()
    if pid == 0:
        # 控制口只归桥自己用，不留给里面的程序
        try:
            os.close(3)
        except OSError:
            pass
        os.execvp(cmd[0], cmd)
    resize(fd, cols, rows)

    def stop(*_):
        raise Stop()
    for s in (signal.SIGHUP, signal.SIGTERM, signal.SIGINT):
        signal.signal(s, stop)
    # 这个会话用的是哪个终端（收掉时按它找还活着的进程）；子进程刚起来时可能还查不到，查几次
    tty = ''
    for _ in range(10):
        tty = subprocess.run(['/bin/ps', '-o', 'tty=', '-p', str(pid)], capture_output=True, text=True, encoding='utf-8', errors='replace').stdout.strip()
        if tty and tty != '??':
            break
        time.sleep(0.05)
    watch, pending = [0, fd, 3], b''
    try:
        while True:
            ready, _, _ = select.select(watch, [], [])
            if fd in ready:
                try:
                    data = os.read(fd, 65536)
                except OSError:
                    data = b''
                if not data:
                    break
                os.write(1, data)
            # 改大小先于打字：两样同时到时，后打进去的命令看到的得是新大小
            if 3 in ready:
                data = os.read(3, 4096)
                if not data:
                    watch.remove(3)
                pending += data
                while b'\n' in pending:
                    line, pending = pending.split(b'\n', 1)
                    parts = line.decode('ascii', 'ignore').split()
                    if len(parts) == 3 and parts[0] == 'resize' and parts[1].isdigit() and parts[2].isdigit():
                        resize(fd, int(parts[1]), int(parts[2]))
            if 0 in ready:
                data = os.read(0, 65536)
                if not data:
                    # 终端服务没了、或者叫这个会话收掉
                    break
                os.write(fd, data)
    except (Stop, BrokenPipeError, OSError):
        pass
    for s in (signal.SIGHUP, signal.SIGTERM, signal.SIGINT):
        signal.signal(s, signal.SIG_IGN)
    sys.exit(sweep(fd, pid, tty))


main()
